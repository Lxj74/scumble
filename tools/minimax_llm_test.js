// MiniMax's language models (M4, M3.1 Flash) for the assistant and prompt upsampling, in plain Node, no Electron and
// no key:
//   node tools/minimax_llm_test.js
// Built from MiniMax's docs of 2026-12-16 (platform.minimax.io: Chat Completions, the model matrix, the error codes);
// never run against the live API. Checks the registry rows and the price table, the assistant's request body (the
// length field, the effort, stream_options, no temperature), errors that come as HTTP 200 with base_resp (final words
// for an empty balance or a refused key, the server's own words for the rest, none for status_code 0), and the
// upsampler's request (MiniMax's /v1, the MiniMax key, effort "low", room for the thinking) and its base_resp error.
// ./keys and ./settings are stubbed as in tools/llm_images_test.js.
"use strict";

const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..");
const llmPath = path.join(ROOT, "electron", "main", "llm.js");
const KEY = "sk-minimax-0123456789abcdef";

const orig = Module._load;
Module._load = function (request, parent, ...rest) {
    if (request === "electron") return { app: { getPath: () => path.join(os.tmpdir(), "scumble-minimax-llm-test") }, safeStorage: {} };
    if (parent && parent.filename === llmPath) {
        if (request === "./keys") return { get: (id) => (id === "minimax" ? KEY : ""), describe: (id) => ({ set: id === "minimax" }) };
        if (request === "./settings") return { get: () => ({ llm: {} }) };
    }
    return orig.call(this, request, parent, ...rest);
};
let llm;
try { llm = require(llmPath); } finally { Module._load = orig; }
const { PROVIDERS, ORDER, providerOf } = require(path.join(ROOT, "electron", "main", "assistant", "providers.js"));
const chat = require(path.join(ROOT, "electron", "main", "assistant", "chat.js"));
const models = require(path.join(ROOT, "electron", "main", "assistant", "models.js"));

const results = [];
function check(what, ok, detail) {
    results.push(!!ok);
    console.log(`[${ok ? "ok" : "FAIL"}] ${what}${!ok && detail ? ": " + detail : ""}`);
}
const short = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > 600 ? s.slice(0, 600) + " ..." : s; };

(async () => {
    // ---- 1. the registry and the prices --------------------------------------------------------------------------
    const p = PROVIDERS.minimax;
    check("registry: a MiniMax row on the image key, Chat Completions at api.minimax.io/v1", p && p.family === "chat" && p.key === "minimax" && p.base === "https://api.minimax.io/v1", short(p));
    check("registry: M4 and M3.1 Flash, in that order", p && p.models.map((m) => m.id).join() === "MiniMax-M4,MiniMax-M3.1-Flash");
    check("registry: in the picker after Z.ai", ORDER.indexOf("minimax") === ORDER.indexOf("zai") + 1, short(ORDER));
    check("registry: providerOf knows minimax:MiniMax-M4", (providerOf("minimax:MiniMax-M4") || {}).provider === "minimax");
    const row = models.PRICES && models.PRICES.minimax;
    check("prices: M4 0.80 / 3.10 / 0.05, M3.1 Flash 0.15 / 0.60 / 0.015", row
        && JSON.stringify(row["MiniMax-M4"]) === JSON.stringify([0.80, 3.10, 0.05, null])
        && JSON.stringify(row["MiniMax-M3.1-Flash"]) === JSON.stringify([0.15, 0.60, 0.015, null]), short(row));

    // ---- 2. the assistant's body ---------------------------------------------------------------------------------
    const body = chat._bodyFor({ model: "MiniMax-M4", system: "sys", tools: [{ type: "function", function: { name: "t", parameters: {} } }], maxTokens: 32000, dialect: p.dialect }, [{ role: "user", content: "hi" }]);
    check("body: max_completion_tokens (the thinking counts toward it), no max_tokens", body.max_completion_tokens === 32000 && !("max_tokens" in body), short(body));
    check("body: reasoning_effort high, never a disabled thinking", body.reasoning_effort === "high" && !body.thinking, short(body));
    check("body: stream with usage, no temperature or top_p (fixed on M4)", body.stream === true && body.stream_options && body.stream_options.include_usage === true && !("temperature" in body) && !("top_p" in body));
    check("body: tools without strict (MiniMax's schema has none)", body.tools && body.tools[0] && !("strict" in body.tools[0].function));

    // ---- 3. errors as HTTP 200 with base_resp --------------------------------------------------------------------
    const d = p.dialect;
    const fw = (status, j) => chat._finalWords(d, status, JSON.stringify(j));
    check("base_resp 1008: the balance is empty, final", /balance is empty/.test(fw(200, { base_resp: { status_code: 1008, status_msg: "insufficient balance" } }) || ""));
    check("base_resp 2049: the key is refused, final", /refused the key/.test(fw(200, { base_resp: { status_code: 2049, status_msg: "invalid api key" } }) || ""));
    check("base_resp 1002 (rate limit): not final, so the retry rules keep it", fw(429, { base_resp: { status_code: 1002, status_msg: "rate limit" } }) === null);
    check("base_resp 0: no error", chat._baseRespError(d, { base_resp: { status_code: 0, status_msg: "" } }) === null);
    const other = chat._baseRespError(d, { base_resp: { status_code: 2013, status_msg: "invalid params, max_completion_tokens" } });
    check("base_resp 2013: the server's words with the code", other && other.words === "invalid params, max_completion_tokens (2013)", short(other));
    check("another dialect reads no base_resp", chat._baseRespError(PROVIDERS.moonshot.dialect, { base_resp: { status_code: 1008 } }) === null);

    // ---- 4. the upsampler ----------------------------------------------------------------------------------------
    const list = llm.list().filter((m) => m.provider === "minimax");
    check("upsampler: M3.1 Flash and M4 rows on the MiniMax key", list.map((m) => m.model).join() === "MiniMax-M3.1-Flash,MiniMax-M4" && list.every((m) => m.key), short(list));
    const sent = [];
    let answer = { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "a red sneaker on white marble", reasoning_content: "thinking..." } }], base_resp: { status_code: 0, status_msg: "" } };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        sent.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
        return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    };
    try {
        const crop = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("CROP")]);
        const res = await llm.ask({ id: "minimax:MiniMax-M3.1-Flash", instruction: "rewrite", image: crop, maxTokens: 2048 });
        const s = sent[0] || {};
        check("upsampler: POST to api.minimax.io/v1/chat/completions with the MiniMax key", s.url === "https://api.minimax.io/v1/chat/completions" && s.headers && s.headers.Authorization === "Bearer " + KEY, short(s.url));
        check("upsampler: effort low and twice the asked tokens for the thinking", s.body && s.body.reasoning_effort === "low" && s.body.max_tokens === 4096 && s.body.model === "MiniMax-M3.1-Flash", short(s.body && { ...s.body, messages: undefined }));
        check("upsampler: the crop goes as a picture", s.body && JSON.stringify(s.body.messages).includes("image_url"));
        check("upsampler: the answer is the content, not the reasoning", res && res.text === "a red sneaker on white marble", short(res));

        answer = { base_resp: { status_code: 1008, status_msg: "insufficient balance" } };
        let err = null;
        try { await llm.ask({ id: "minimax:MiniMax-M4", instruction: "rewrite", maxTokens: 1024 }); } catch (e) { err = e; }
        check("upsampler: a base_resp error in an HTTP 200 fails with MiniMax's words and code, without the key", err && /insufficient balance \(1008\)/.test(err.message) && !err.message.includes(KEY), short(err && err.message));
    } finally {
        globalThis.fetch = realFetch;
    }

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed} of ${results.length} checks passed`);
    console.log(passed === results.length ? "PASS" : "FAIL");
    process.exit(passed === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

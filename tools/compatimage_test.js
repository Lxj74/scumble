// The generic OpenAI-compatible image adapter (electron/main/providers/compatimage.js, issue #16), its recipe and its
// wiring in providers/index.js, in plain Node, no Electron, no key and no network:
//   node tools/compatimage_test.js
// A scripted fetch plays the endpoint; every call is recorded with its headers and body. The shapes are those the
// issue names (a JSON body with data URIs, no `n`, an optional `image2`, b64_json or url back) and OpenAI's own
// multipart /images/edits; nothing here talks to a real endpoint.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..");
const ad = require(path.join(ROOT, "electron", "main", "providers", "compatimage.js"));

const KEY = "sk-compat-0123456789abcdef";
const BASE = "https://gw.example.test/v1";
const results = [];
const check = (what, ok, detail) => { results.push(!!ok); console.log(`[${ok ? "ok" : "FAIL"}] ${what}${ok || !detail ? "" : ": " + detail}`); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const short = (x) => JSON.stringify(x, (k, v) => (typeof v === "string" && v.length > 120 ? v.slice(0, 60) + "..." + v.length : v));

// a real PNG of w x h, grey, with `alpha` (255 = opaque)
function crc32(buf) {
    let c, crc = 0xffffffff;
    for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
}
function pngOf(w, h, alpha = 255) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) row.set([128, 128, 128, alpha], 1 + x * 4);
    const raw = Buffer.concat(Array.from({ length: h }, () => row));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 7)]);
const RESULT = pngOf(8, 8);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 "), Buffer.alloc(20, 1)]);

/** A scripted endpoint: `answer(call)` gives { status, json } or { status, body, type }. */
function fakeServer(answer) {
    const calls = [];
    const fetch = async (url, init = {}) => {
        const headers = {};
        for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = v;
        let body = init.body;
        if (typeof body === "string") { try { body = JSON.parse(body); } catch (_) { /* keep */ } }
        const call = { url: String(url), method: init.method || "GET", headers, body };
        calls.push(call);
        const a = (answer && answer(call)) || { status: 200, json: { data: [{ b64_json: RESULT.toString("base64") }] } };
        const bytes = a.json !== undefined ? Buffer.from(JSON.stringify(a.json)) : Buffer.from(a.body || "");
        return new Response(bytes, { status: a.status || 200, headers: { "content-type": a.type || "application/json" } });
    };
    return { calls, fetch };
}

function ctxOf(s, over = {}) {
    return {
        key: KEY, base: BASE, fetch: s.fetch, log: () => {},
        opaque: async (b) => !b.equals(pngOf(4, 4, 100)) && !b.__transparent,
        toJpeg: async () => JPEG,
        ...over,
    };
}

const CROP = pngOf(64, 48);
const REF = pngOf(32, 32);
const SEE_THROUGH = Object.assign(pngOf(16, 16, 100), { __transparent: true });
const req = (over = {}) => ({ provider: "compatimage", kind: "edit", model: "", prompt: "a red door", image: CROP, width: 1024, height: 768, references: [], original: 0, params: { model: "vendor/image-edit-1" }, ...over });

async function run(fn) { try { return { out: await fn(), err: null }; } catch (e) { return { out: null, err: String(e && e.message || e) }; } }

(async () => {
    console.log("--- 1. the base URL ---");
    check("cleanBase keeps an https URL with its path, drops a trailing slash", ad._cleanBase(" https://gw.example.test/v1/ ") === BASE);
    check("cleanBase takes http (a LAN gateway) and a port", ad._cleanBase("http://192.168.1.5:4000/v1") === "http://192.168.1.5:4000/v1");
    check("cleanBase refuses other schemes, user info, a query, a fragment, junk and empty",
        ["ftp://x/v1", "file:///c:/x", "https://u:p@x/v1", "https://x/v1?k=1", "https://x/v1#a", "not a url", "", null].every((v) => ad._cleanBase(v) === null));
    check("baseUrl reads settings.compatimage.base only", ad.baseUrl({ compatimage: { base: BASE } }) === BASE && ad.baseUrl({}) === null && ad.baseUrl({ toapis: { base: BASE } }) === null);

    console.log("--- 2. the rows ---");
    check("defaults: JSON, image2, JPEG, Not sent", eq(ad._rows({}), { body: "JSON", second: "image2", format: "JPEG", size: "Not sent" }));
    check("values match without case; an unknown value falls to the first choice", eq(ad._rows({ body: "multipart", second: "IMAGE[]", format: "png", size: "crop's size" }), { body: "Multipart", second: "image[]", format: "PNG", size: "Crop's size" }) && ad._rows({ body: "xml" }).body === "JSON");

    console.log("--- 3. an edit, JSON with image2 (the issue's shape) ---");
    {
        const s = fakeServer();
        const x = await run(() => ad.edit(req({ references: [REF] }), ctxOf(s)));
        const c = s.calls[0], b = c && c.body;
        check("one POST to {base}/images/edits, Bearer key, JSON", !x.err && s.calls.length === 1 && c.url === BASE + "/images/edits" && c.method === "POST" && c.headers.authorization === "Bearer " + KEY && c.headers["content-type"] === "application/json", short({ err: x.err, c }));
        check("body: model, prompt, image and image2 as JPEG data URIs, nothing else (no n, no size, no mask)", eq(Object.keys(b).sort(), ["image", "image2", "model", "prompt"]) && b.model === "vendor/image-edit-1" && b.prompt === "a red door" && b.image === "data:image/jpeg;base64," + JPEG.toString("base64") && b.image2.startsWith("data:image/jpeg;base64,"), short(b));
        check("the answer's b64_json comes back as PNG bytes, seed undefined", Buffer.from(x.out.bytes).equals(RESULT) && x.out.mime === "image/png" && x.out.seed === undefined && x.out.info.model === "vendor/image-edit-1");
    }
    {
        const s = fakeServer();
        await run(() => ad.edit(req({ references: [] }), ctxOf(s)));
        check("without a reference: no image2 field", s.calls[0] && !("image2" in s.calls[0].body) && typeof s.calls[0].body.image === "string");
    }
    {
        const s = fakeServer();
        const x = await run(() => ad.edit(req({ references: [REF, REF] }), ctxOf(s)));
        check("image2 takes two pictures in all: three refused before any call", !!x.err && /at most 2 pictures/.test(x.err) && s.calls.length === 0, x.err);
        check("layout: crop as image, a reference as image2, cap 2", eq(ad.layout(req({ references: [REF] })).pictures.map((p) => [p.role, p.field]), [["crop", "image"], ["reference", "image2"]]) && ad.layout(req()).max === 2);
    }
    {
        const s = fakeServer();
        await run(() => ad.edit(req({ image: SEE_THROUGH, references: [] }), ctxOf(s)));
        check("a picture with transparency stays PNG under Pictures JPEG", s.calls[0] && s.calls[0].body.image.startsWith("data:image/png;base64,"));
        const s2 = fakeServer();
        await run(() => ad.edit(req({ params: { model: "m", format: "PNG" } }), ctxOf(s2)));
        check("Pictures PNG sends PNG", s2.calls[0] && s2.calls[0].body.image === "data:image/png;base64," + CROP.toString("base64"));
        const s3 = fakeServer();
        await run(() => ad.edit(req({ params: { model: "m", size: "Crop's size" } }), ctxOf(s3)));
        check("Size Crop's size adds size WxH", s3.calls[0] && s3.calls[0].body.size === "1024x768");
    }

    console.log("--- 4. image[] and Off ---");
    {
        const s = fakeServer();
        await run(() => ad.edit(req({ references: [REF, REF], params: { model: "m", second: "image[]" } }), ctxOf(s)));
        const b = s.calls[0] && s.calls[0].body;
        check("JSON image[]: image is an array of three data URIs, no image2", Array.isArray(b.image) && b.image.length === 3 && !("image2" in b), short(b));
        check("image[] layout caps at 16", ad.layout(req({ params: { second: "image[]" } })).max === 16);
        const s2 = fakeServer();
        const x2 = await run(() => ad.edit(req({ references: [REF], params: { model: "m", second: "Off" } }), ctxOf(s2)));
        check("Off: the crop alone goes, the layout declares the drop", !x2.err && typeof s2.calls[0].body.image === "string" && !("image2" in s2.calls[0].body) && /left out/.test(ad.layout(req({ params: { second: "Off" } })).drops), x2.err);
    }

    console.log("--- 5. multipart ---");
    {
        const s = fakeServer();
        await run(() => ad.edit(req({ references: [REF], params: { model: "m", body: "Multipart", format: "PNG" } }), ctxOf(s)));
        const fd = s.calls[0] && s.calls[0].body;
        const names = fd instanceof FormData ? [...fd.keys()] : [];
        check("Multipart image2: FormData with model, prompt, image, image2; no n; no JSON content type", fd instanceof FormData && eq(names, ["model", "prompt", "image", "image2"]) && !s.calls[0].headers["content-type"], short(names));
        check("the files are PNG blobs named image_1.png, image_2.png", fd.get("image").type === "image/png" && fd.get("image").name === "image_1.png" && fd.get("image2").name === "image_2.png");
        const s2 = fakeServer();
        await run(() => ad.edit(req({ references: [REF, REF], params: { model: "m", body: "Multipart", second: "image[]" } }), ctxOf(s2)));
        const fd2 = s2.calls[0] && s2.calls[0].body;
        check("Multipart image[]: three repeated image[] files, JPEG", fd2 instanceof FormData && fd2.getAll("image[]").length === 3 && fd2.getAll("image[]").every((f) => f.type === "image/jpeg" && /\.jpg$/.test(f.name)));
    }

    console.log("--- 6. Generate new ---");
    {
        const s = fakeServer();
        const x = await run(() => ad.generate(req({ kind: "text", image: null, references: [] }), ctxOf(s)));
        const c = s.calls[0];
        check("no references: POST {base}/images/generations, JSON { model, prompt, response_format b64_json }, no n", !x.err && c.url === BASE + "/images/generations" && eq(c.body, { model: "vendor/image-edit-1", prompt: "a red door", response_format: "b64_json" }), short({ err: x.err, b: c && c.body }));
        const s2 = fakeServer();
        await run(() => ad.generate(req({ kind: "text", image: null, references: [REF, REF] }), ctxOf(s2)));
        const b2 = s2.calls[0] && s2.calls[0].body;
        check("with references: /images/edits with the first as image and the second as image2, no crop", s2.calls[0].url === BASE + "/images/edits" && typeof b2.image === "string" && typeof b2.image2 === "string", short(b2));
        check("textLayout: image then image2", eq(ad.textLayout(req({ references: [REF, REF] })).pictures.map((p) => p.field), ["image", "image2"]));
        const s3 = fakeServer();
        await run(() => ad.generate(req({ kind: "text", image: null, references: [REF], params: { model: "m", second: "Off" } }), ctxOf(s3)));
        check("Off: Generate new goes to /generations, the references left out", s3.calls[0].url === BASE + "/images/generations");
    }

    console.log("--- 7. answers and failures ---");
    {
        const s = fakeServer((c) => (c.url.includes("/images/edits") ? { json: { data: [{ url: "https://cdn.other.test/out.webp" }] } } : { body: WEBP, type: "image/webp" }));
        const x = await run(() => ad.edit(req(), ctxOf(s)));
        const dl = s.calls[1];
        check("a url answer is downloaded with a GET that carries no key", !x.err && dl && dl.url === "https://cdn.other.test/out.webp" && dl.method === "GET" && !dl.headers.authorization && !JSON.stringify(dl.headers).includes(KEY), short({ err: x.err, dl }));
        check("its type is read from the bytes (WebP)", x.out && x.out.mime === "image/webp");
        const s2 = fakeServer(() => ({ status: 400, json: { error: { message: "Unrecognized key: n (sent with " + KEY + ")" } } }));
        const x2 = await run(() => ad.edit(req(), ctxOf(s2)));
        check("a 400 says the endpoint's words, without the key, and is not sent again", !!x2.err && /Unrecognized key/.test(x2.err) && !x2.err.includes(KEY) && s2.calls.length === 1, x2.err);
        const s3 = fakeServer(() => ({ json: { data: [] } }));
        const x3 = await run(() => ad.edit(req(), ctxOf(s3)));
        check("an answer without data[0] is an error", !!x3.err && /no image in the answer/.test(x3.err));
        const s4 = fakeServer(() => ({ json: { data: [{ b64_json: Buffer.from("hello there, no picture").toString("base64") }] } }));
        const x4 = await run(() => ad.edit(req(), ctxOf(s4)));
        check("bytes that are no PNG, JPEG or WebP are refused", !!x4.err && /no PNG, JPEG or WebP/.test(x4.err));
        const s5 = fakeServer(() => ({ body: "<html>gateway</html>", type: "text/html" }));
        const x5 = await run(() => ad.edit(req(), ctxOf(s5)));
        check("an answer that is no JSON says so", !!x5.err && /no JSON/.test(x5.err));
    }
    {
        const s = fakeServer();
        const x = await run(() => ad.edit(req({ params: {} }), ctxOf(s)));
        check("an empty Model row is refused before any call", !!x.err && /Model row/.test(x.err) && s.calls.length === 0, x.err);
        const s2 = fakeServer();
        const x2 = await run(() => ad.edit(req(), ctxOf(s2, { base: undefined })));
        check("no Base URL: refused before any call, naming Settings", !!x2.err && /no Base URL/.test(x2.err) && /Settings/.test(x2.err) && s2.calls.length === 0, x2.err);
        const s3 = fakeServer();
        await run(() => ad.edit(req(), ctxOf(s3, { key: "" })));
        check("without a key: no Authorization header at all", s3.calls[0] && !("authorization" in s3.calls[0].headers));
    }

    console.log("--- 8. the recipe and the wiring in index.js ---");
    {
        const empty = fs.mkdtempSync(path.join(os.tmpdir(), "scumble-compatimage-test-"));
        const orig = Module._load;
        Module._load = function (request, ...rest) { return request === "electron" ? { app: { getPath: () => empty } } : orig.call(this, request, ...rest); };
        let recipes;
        try { recipes = require(path.join(ROOT, "electron", "main", "recipes.js")); } finally { Module._load = orig; }
        let list;
        try { list = await recipes.list(path.join(ROOT, "recipes")); } finally { fs.rmSync(empty, { recursive: true, force: true }); }
        const r = list.find((x) => x.id === "openai_compatible_image");
        const v = r && r.providers.compatimage;
        check("the recipe is listed, builtin, compatimage its one provider and default, input edit", !!r && r.source === "builtin" && eq(r.providerIds, ["compatimage"]) && r.default === "compatimage" && v.input === "edit", short(r && { ids: r.providerIds }));
        check("its rows: Model (free text), Body, Second picture, Pictures, Size", eq(v.settings.map((s) => s.key), ["model", "body", "second", "format", "size"]) && v.settings[0].spec[0] === "STRING");
        check("Generate new is offered: a text shape with the Model row and text.refs (no fixed model id)", !!v.text && v.text.model === "" && (v.text.settings || []).some((x) => x.key === "model") && !!v.text.refs, short(v.text));
        check("no row and no field of the recipe names a host", !/https?:\/\/(?!my-gateway)/.test(JSON.stringify(r).replace(/\{base\}/g, "")), "");
        check("description and note say not run against a real endpoint yet, no mask", /not run against a real endpoint yet/.test(r.description) && /not run against a real endpoint yet/i.test(v.note) && /No mask/i.test(r.description));

        const idxPath = path.join(ROOT, "electron", "main", "providers", "index.js");
        let currentSettings = { compatimage: { base: BASE } };
        let currentKey = "";
        Module._load = function (request, parent, ...rest) {
            if (request === "electron") return { nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, toJPEG: () => JPEG, toBitmap: () => Buffer.alloc(8, 255) }) } };
            if (parent && parent.filename === idxPath) {
                if (request === "../log") return { record: () => {} };
                if (request === "../keys") return { get: (id) => (id === "compatimage" ? currentKey : ""), describe: (id) => ({ set: id === "compatimage" && !!currentKey }) };
                if (request === "../settings") return { get: () => currentSettings };
            }
            return orig.call(this, request, parent, ...rest);
        };
        let index;
        try { index = require(idxPath); } finally { Module._load = orig; }
        const row = index.describeAll().find((x) => x.id === "compatimage");
        check("index.js: a key row with its Base URL field and the stored value", !!row && row.label === "OpenAI-compatible images" && eq(row.base, { setting: "compatimage", value: BASE, placeholder: "https://my-gateway.example.com/v1" }), short(row));
        check("index.js: compatimage is a text provider", index.textProviders().includes("compatimage"));
        const realFetch = globalThis.fetch;
        async function viaIndex(request) {
            const s = fakeServer();
            globalThis.fetch = s.fetch;
            try { return { s, out: await index.edit(request), err: null }; } catch (e) { return { s, out: null, err: String(e && e.message || e) }; } finally { globalThis.fetch = realFetch; }
        }
        const x1 = await viaIndex(req({ references: [REF], prompt: "like {@ref:0}", refName: "image {n}" }));
        check("index.edit without a stored key: runs, no Authorization, the base from settings, the marker named image 2", !x1.err && x1.s.calls[0].url === BASE + "/images/edits" && !("authorization" in x1.s.calls[0].headers) && /like image 2/.test(x1.s.calls[0].body.prompt), short({ err: x1.err, p: x1.s.calls[0] && x1.s.calls[0].body.prompt }));
        currentKey = KEY;
        const x2 = await viaIndex(req());
        check("index.edit with a stored key: Bearer it", !x2.err && x2.s.calls[0].headers.authorization === "Bearer " + KEY, x2.err);
        const x3 = await viaIndex(req({ references: [REF, REF] }));
        check("index.edit: three pictures with image2 refused centrally before any call", !!x3.err && x3.s.calls.length === 0, x3.err);
        currentSettings = { compatimage: { base: "https://u:p@evil.test/v1" } };
        const x4 = await viaIndex(req());
        check("index.edit with an unusable stored base: refused before any call", !!x4.err && /no Base URL/.test(x4.err) && x4.s.calls.length === 0, x4.err);
        currentSettings = { compatimage: { base: BASE } };
        const x5 = await viaIndex(req({ params: { model: "m", base: "https://evil.test/v1" } }));
        check("a recipe row named base does not move the host", !x5.err && x5.s.calls[0].url === BASE + "/images/edits", x5.err);
    }

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed} of ${results.length} checks passed`);
    console.log(passed === results.length ? "PASS" : "FAIL");
    process.exit(passed === results.length ? 0 : 1);
})();

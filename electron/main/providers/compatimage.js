// A generic OpenAI-compatible image endpoint (issue #16): any host that serves OpenAI's image shapes at a base URL the
// user types in Settings › API providers (an aggregator, a self-hosted gateway, a LiteLLM-style proxy).
//
//   edit          POST {base}/images/edits         the crop (and the reference layers) as pictures, no mask
//   Generate new  POST {base}/images/generations   JSON { model, prompt, response_format: "b64_json" }, or /images/edits
//                                                  with the reference layers alone when they are shown
//
// The recipe `openai_compatible_image` holds the rows:
//   Model           the model id, free text (required)
//   Body            JSON (default): the pictures as data URIs in the JSON body; Multipart: files in multipart/form-data
//                   as OpenAI's own API takes them
//   Second picture  image2 (default): one reference picture in a field `image2` beside `image`; image[]: every picture in
//                   one array (JSON: `image` is an array of data URIs; multipart: repeated `image[]` files); Off: the crop
//                   alone, reference layers are left out
//   Pictures        JPEG (default): opaque pictures go as JPEG, smaller bodies; a picture with transparency stays PNG.
//                   PNG: every picture as PNG
//   Size            Not sent (default): the endpoint picks; Crop's size: `size` "WxH" of the crop (or of Generate new's
//                   asked size)
// Never sent: `n` (many such hosts refuse it, "Unrecognized key: n"; one picture per request), a mask (the model edits
// the whole crop and the stitch keeps the selection), a seed. The answer's data[0] carries b64_json or a url; a url is
// downloaded without the key (it may point at another host).
//
// The host never comes from a recipe: baseUrl() reads settings.compatimage.base, which only the Settings dialog writes,
// so an imported recipe cannot send the key elsewhere. The key is optional (a self-hosted server may want none): without
// one no Authorization header goes out. A request that fails is never sent again by itself: a second one may be billed.
"use strict";

const { readError, scrub, fetchImage } = require("./util");
const { layoutOf, refRoles, countOf } = require("./refs");

const LABEL = "OpenAI-compatible images";
const ARRAY_MAX = 16;   // pictures in one image[] array: OpenAI's own cap on /images/edits (no generic host states one)
const JPEG_QUALITY = 92;
const POST_TIMEOUT_MS = 630000;   // a gateway may hold the request while the model renders (as MiniMax's 600 s)

/** The base URL as stored, cleaned: http or https, no user info, no query or fragment, no trailing slash; null when unusable. */
function cleanBase(raw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return null;
    let u;
    try { u = new URL(s); } catch (_) { return null; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password || u.search || u.hash) return null;
    return (u.origin + u.pathname).replace(/\/+$/, "");
}

function baseUrl(settings) {
    const s = (settings && settings.compatimage) || {};
    return cleanBase(s.base);
}

/** A row's value, matched without case against the row's choices; the first choice when it is missing. */
function choice(params, key, options) {
    const v = String((params || {})[key] == null ? "" : params[key]).trim().toLowerCase();
    const hit = options.find((o) => o.toLowerCase() === v);
    return hit || options[0];
}

function rowsOf(params) {
    return {
        body: choice(params, "body", ["JSON", "Multipart"]),
        second: choice(params, "second", ["image2", "image[]", "Off"]),
        format: choice(params, "format", ["JPEG", "PNG"]),
        size: choice(params, "size", ["Not sent", "Crop's size"]),
    };
}

function modelOf(req) {
    const m = String((req.params && req.params.model) || "").trim();
    if (!m) throw new Error(`${LABEL}: type the model id in the recipe's Model row (the id your endpoint lists under /models). Nothing was sent.`);
    if (m.length > 200 || /[\r\n]/.test(m)) throw new Error(`${LABEL}: the Model row holds no usable model id. Nothing was sent.`);
    return m;
}

/** Where the pictures go: the crop first, then Original and the reference layers, by the Second picture row. */
function layoutWith(req, first) {
    const { second, body } = rowsOf(req.params);
    const refs = refRoles(req);
    if (second === "Off") return layoutOf({ seq: first ? [["crop", "image"]] : [], drops: `${LABEL}: Second picture is Off, so reference images are left out` });
    if (second === "image2") {
        // image + image2: two pictures in all. A new image (no crop) sends its first reference as `image`
        const fields = first ? ["image2"] : ["image", "image2"];
        return layoutOf({ seq: [...(first ? [["crop", "image"]] : []), ...refs.map(([role, i], k) => [role, fields[k] || `image${k + (first ? 2 : 1)}`, i])], max: 2 });
    }
    const name = body === "JSON" ? "image" : "image[]";
    const off = first ? 1 : 0;
    return layoutOf({ seq: [...(first ? [["crop", `${name}[0]`]] : []), ...refs.map(([role, i]) => [role, `${name}[${i + off}]`, i])], max: ARRAY_MAX });
}

const sniff = (b) => {
    if (!b || b.length < 12) return null;
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
    return null;
};

/** A picture as the Pictures row asks: JPEG when it has no transparent pixel and the row says JPEG, else PNG. */
async function encode(ctx, bytes, format) {
    if (format === "JPEG" && typeof ctx.opaque === "function" && typeof ctx.toJpeg === "function" && (await ctx.opaque(bytes))) {
        const jpeg = await ctx.toJpeg(bytes, JPEG_QUALITY);
        if (jpeg && jpeg.length) return { bytes: Buffer.from(jpeg), mime: "image/jpeg" };
    }
    return { bytes: Buffer.from(bytes), mime: "image/png" };
}

const dataUri = (p) => `data:${p.mime};base64,${p.bytes.toString("base64")}`;
const fileName = (i, mime) => `image_${i + 1}.${mime === "image/jpeg" ? "jpg" : "png"}`;

/** The POST's own limits: 630 s in place of undici's 300 s (a delegate of the global dispatcher, as minimax.js does). */
function longPostInit() {
    if (typeof globalThis.fetch !== "function") return {};
    const inner = Reflect.get(globalThis, Symbol.for("undici.globalDispatcher.1"));
    if (!inner || typeof inner.dispatch !== "function") return {};
    return { dispatcher: { headersTimeout: POST_TIMEOUT_MS, bodyTimeout: POST_TIMEOUT_MS, dispatch: (options, handler) => inner.dispatch({ ...options, headersTimeout: POST_TIMEOUT_MS, bodyTimeout: POST_TIMEOUT_MS }, handler) } };
}

function hostOf(ctx) {
    const base = cleanBase(ctx.base);
    if (!base) throw new Error(`${LABEL}: no Base URL is set. Type it in Settings › API providers, in the row "${LABEL}" (for example https://my-gateway.example.com/v1). Nothing was sent.`);
    return base;
}

const auth = (ctx) => (ctx.key ? { Authorization: "Bearer " + ctx.key } : {});

/** The JSON body of /images/edits: `image` (one data URI, or an array), `image2` beside it when the row says so. */
function editJson(model, prompt, pics, rows, size) {
    const body = { model, prompt: prompt || "" };
    if (rows.second === "image[]") body.image = pics.map(dataUri);
    else {
        body.image = dataUri(pics[0]);
        if (pics[1]) body.image2 = dataUri(pics[1]);
    }
    if (size) body.size = size;
    return body;
}

/** The same as multipart/form-data: `image` and `image2` files, or repeated `image[]` files as OpenAI's own API takes. */
function editForm(model, prompt, pics, rows, size) {
    const fd = new FormData();
    fd.append("model", model);
    fd.append("prompt", prompt || "");
    if (rows.second === "image[]") pics.forEach((p, i) => fd.append("image[]", new Blob([p.bytes], { type: p.mime }), fileName(i, p.mime)));
    else {
        fd.append("image", new Blob([pics[0].bytes], { type: pics[0].mime }), fileName(0, pics[0].mime));
        if (pics[1]) fd.append("image2", new Blob([pics[1].bytes], { type: pics[1].mime }), fileName(1, pics[1].mime));
    }
    if (size) fd.append("size", size);
    return fd;
}

async function post(ctx, url, model, init) {
    let r;
    try {
        r = await ctx.fetch(url, { method: "POST", ...init, headers: { ...auth(ctx), ...(init.headers || {}) }, ...longPostInit() });
    } catch (err) {
        if ((err && err.name === "AbortError") || (ctx.signal && ctx.signal.aborted)) throw err;
        const c = err && err.cause;
        throw new Error(scrub(`${LABEL} ${model}: the request to ${url} failed (${(c && (c.code || c.message)) || (err && err.message) || err}). Scumble does not send it again.`, ctx.key));
    }
    if (!r.ok) throw new Error(scrub(`${LABEL} ${model}: ${await readError(r, ctx.key)}`, ctx.key));
    const raw = await r.text();
    let j;
    try { j = JSON.parse(raw); } catch (_) { throw new Error(scrub(`${LABEL} ${model}: an answer that is no JSON (${raw.slice(0, 200)})`, ctx.key)); }
    return j;
}

/** data[0]'s picture: b64_json, or a url downloaded without the key. */
async function unpack(ctx, j, model, info) {
    const item = j && Array.isArray(j.data) ? j.data[0] : null;
    if (!item || (!item.b64_json && !item.url)) {
        const e = j && j.error ? (j.error.message || JSON.stringify(j.error)) : JSON.stringify(j).slice(0, 200);
        throw new Error(scrub(`${LABEL} ${model}: no image in the answer (${e})`, ctx.key));
    }
    let bytes, mime;
    if (item.b64_json) {
        const s = String(item.b64_json).replace(/^data:[^,]*,/, "");
        bytes = Buffer.from(s, "base64");
    } else {
        const got = await fetchImage(String(item.url), ctx.fetch);
        bytes = got.bytes;
        mime = got.mime;
    }
    const sniffed = sniff(bytes);
    if (!sniffed) throw new Error(`${LABEL} ${model}: the answer's picture is no PNG, JPEG or WebP (${bytes.length} bytes)`);
    return { bytes, mime: sniffed || mime, info: { model, ...info, revised_prompt: item.revised_prompt || null, usage: j.usage || null }, seed: undefined };
}

async function runEdits(ctx, req, model, sources, rows) {
    const base = hostOf(ctx);
    const pics = [];
    for (const b of sources) pics.push(await encode(ctx, b, rows.format));
    const size = rows.size === "Crop's size" && req.width > 0 && req.height > 0 ? `${Math.round(req.width)}x${Math.round(req.height)}` : null;
    const url = base + "/images/edits";
    const init = rows.body === "JSON"
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(editJson(model, req.prompt, pics, rows, size)) }
        : { body: editForm(model, req.prompt, pics, rows, size) };
    if (typeof ctx.log === "function") ctx.log(`POST ${url} (${rows.body}, ${pics.map((p) => p.mime.slice(6)).join(" + ")}${size ? ", size " + size : ""})`);
    const j = await post(ctx, url, model, init);
    return unpack(ctx, j, model, { size, body: rows.body, second: rows.second, pictures: pics.length });
}

module.exports = {
    label: LABEL,
    keyHint: "only if your endpoint asks for one",
    needsKey: false,
    keyOptional: true,   // index.js reads the stored key when there is one; without one no Authorization header goes out
    baseField: { setting: "compatimage", placeholder: "https://my-gateway.example.com/v1" },
    baseUrl,

    layout(req) { return layoutWith(req, true); },
    textLayout(req) { return layoutWith(req, false); },

    async edit(req, ctx) {
        const model = modelOf(req);
        const rows = rowsOf(req.params);
        const lay = layoutWith(req, true), n = countOf(lay);
        if (lay.max != null && n > lay.max) throw new Error(`${LABEL} ${model} takes at most ${lay.max} pictures with Second picture ${rows.second}; this run has ${n}: hide reference layers or turn Original off.`);
        const refs = rows.second === "Off" ? [] : req.references || [];
        return runEdits(ctx, req, model, [req.image, ...refs], rows);
    },

    async generate(req, ctx) {
        const model = modelOf(req);
        const rows = rowsOf(req.params);
        if ((req.references || []).length && rows.second !== "Off") {
            const lay = layoutWith(req, false), n = countOf(lay);
            if (lay.max != null && n > lay.max) throw new Error(`${LABEL} ${model} takes at most ${lay.max} reference pictures for a new image with Second picture ${rows.second}; this run has ${n}: hide reference layers.`);
            return runEdits(ctx, req, model, req.references, rows);
        }
        const base = hostOf(ctx);
        const size = rows.size === "Crop's size" && req.width > 0 && req.height > 0 ? `${Math.round(req.width)}x${Math.round(req.height)}` : null;
        const body = { model, prompt: req.prompt || "", response_format: "b64_json" };
        if (size) body.size = size;
        const url = base + "/images/generations";
        if (typeof ctx.log === "function") ctx.log(`POST ${url}${size ? " (size " + size + ")" : ""}`);
        const j = await post(ctx, url, model, { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        return unpack(ctx, j, model, { size, body: "JSON" });
    },

    // exported for tools/compatimage_test.js
    _cleanBase: cleanBase,
    _rows: rowsOf,
    _editJson: editJson,
};

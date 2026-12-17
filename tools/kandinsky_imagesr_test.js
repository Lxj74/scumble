// Kandinsky ImageSR 2.0 on the user's ComfyUI (recipes/kandinsky_imagesr_local.json), in plain Node, no Electron, no
// ComfyUI and no network:
//   node tools/kandinsky_imagesr_test.js
// The recipe is held against the node pack's own schema as its source defines it (kandinskylab/kandinsky-image-sr,
// comfyui/__init__.py, pack 0.1.2, read 2026-12-17; SCHEMA below): LoadKandinskyImageSR (model, transformer_weights,
// three compile switches, attention) and KandinskyImageSRUpscale (imagesr_model, image, scale "x1" / "x2" / "x4",
// creativity 0-8). The factor goes as the word the node's combo takes (comfyprompt.factorValue, the recipe's
// `factor.values`), on the whole picture (wholePicturePrompt) and on the selection (host_queue.js writes the same value).
// A server without the pack gets a line that names it (lacksNodesText, `needsPack`); Scumble installs nothing.
// The light tier (CLAUDE.md "Working rules"): built from the node's source, never run on a real ComfyUI.
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const util = require("node:util");
const Module = require("node:module");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const RECIPES = path.join(ROOT, "recipes");
const ID = "kandinsky_imagesr_local";

const results = [];
function check(what, ok, detail) {
    results.push(!!ok);
    console.log(`[${ok ? "ok" : "FAIL"}] ${what}${detail ? ": " + detail : ""}`);
}
const eq = (a, b) => util.isDeepStrictEqual(a, b);
const clone = (v) => JSON.parse(JSON.stringify(v));
const short = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > 500 ? s.slice(0, 500) + " ..." : s; };
async function section(name, fn) {
    console.log(`\n--- ${name} ---`);
    try { await fn(); } catch (err) { check(`${name}: ran through`, false, String(err && err.stack || err).split(/\r?\n/).slice(0, 3).join(" ")); }
}

// the node pack's schema (comfyui/__init__.py define_schema), the inputs and what each takes
const SCHEMA = {
    LoadKandinskyImageSR: {
        inputs: { model: "string", transformer_weights: "string", compile_vae_decoder: "boolean", compile_vae_encoder: "boolean", compile_dit: "boolean", attention: "string" },
        output: "KANDINSKY_IMAGESR_MODEL",
    },
    KandinskyImageSRUpscale: {
        inputs: { imagesr_model: "link", image: "link", scale: ["x1", "x2", "x4"], creativity: { min: 0, max: 8 } },
        output: "IMAGE",
    },
};

let USERDATA = "";
function loadRecipes() {
    USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), "scumble-kandinsky-test-"));
    const orig = Module._load;
    const warned = [];
    Module._load = function (request, ...rest) {
        if (request === "electron") return { app: { getPath: () => USERDATA } };
        return orig.call(this, request, ...rest);
    };
    try { return { recipes: require(path.join(ROOT, "electron", "main", "recipes.js")), warned }; } finally { Module._load = orig; }
}
const rawFile = (id) => JSON.parse(fs.readFileSync(path.join(RECIPES, id + ".json"), "utf8"));

async function main() {
    const C = await import(pathToFileURL(path.join(ROOT, "renderer", "editor", "comfyprompt.js")).href);
    const { recipes } = loadRecipes();
    const raw = rawFile(ID);
    const norm = (r) => recipes._normalize(clone(r));

    await section("1. the graph holds the node pack's schema", async () => {
        const p = raw.prompt;
        const loader = Object.values(p).find((n) => n.class_type === "LoadKandinskyImageSR");
        const sr = Object.values(p).find((n) => n.class_type === "KandinskyImageSRUpscale");
        check("one loader and one upscale node, the result read from the upscale node's IMAGE", !!loader && !!sr && raw.result === "sr:0" && p.sr === sr, short(raw.result));
        const typeOk = (want, v) => want === "link" ? Array.isArray(v) : want === "string" ? typeof v === "string" : want === "boolean" ? typeof v === "boolean"
            : Array.isArray(want) ? want.includes(v) : Number.isInteger(v) && v >= want.min && v <= want.max;
        for (const [cls, node] of [["LoadKandinskyImageSR", loader], ["KandinskyImageSRUpscale", sr]]) {
            const want = SCHEMA[cls].inputs;
            const bad = Object.keys(want).filter((k) => !typeOk(want[k], node && node.inputs[k]));
            const extra = Object.keys((node && node.inputs) || {}).filter((k) => !(k in want));
            check(`${cls}: every input of its schema with a value it takes, nothing else`, !bad.length && !extra.length, short({ bad, extra }));
        }
        check("the loader names the published model id (downloaded on its first run) with no transformer file, the native attention, nothing compiled",
            loader.inputs.model === "kandinskylab/Kandinsky-ImageSR-2.0" && loader.inputs.transformer_weights === "" && loader.inputs.attention === "native"
            && !loader.inputs.compile_vae_decoder && !loader.inputs.compile_vae_encoder && !loader.inputs.compile_dit, short(loader.inputs));
        check("the upscale node reads the loader's model and the canvas node's first picture", eq(sr.inputs.imagesr_model, ["loader", 0]) && eq(sr.inputs.image, ["img0", 0])
            && eq(p.img0.inputs.image, ["canvas", 0]) && p.img0.class_type === "ImageFromBatch", short(sr.inputs));
        check("needs: the canvas node, the batch pick and both of the pack's nodes", eq(raw.needs.slice().sort(), ["ImageFromBatch", "InpaintCanvas", "KandinskyImageSRUpscale", "LoadKandinskyImageSR"]), short(raw.needs));
        check("the description names the pack's Registry id, the download on first use, the MIT licence and the cap",
            /kandinsky-imagesr/.test(raw.description) && /8 GB/.test(raw.description) && /MIT/.test(raw.description) && /8192/.test(raw.description), raw.description);
    });

    await section("2. normalized: the factor row 1× / 2× / 4× as the node's words, Creativity a row", async () => {
        const r = norm(raw);
        check("a local upscaler (task upscale, mode local)", r.task === "upscale" && r.mode === "local" && r.kind !== "provider", short({ kind: r.kind, task: r.task }));
        check("its factor: steps 1, 2, 4, default 2, unfixed, the input sr|scale, the words kept",
            eq(r.factor.steps, [1, 2, 4]) && r.factor.default === 2 && r.factor.fixed === false && r.factor.input === "sr|scale" && eq(r.factor.values, { 1: "x1", 2: "x2", 4: "x4" }), short(r.factor));
        check("its limits: 64 px a side at least, 4096 on the long side, an answer up to 8192", eq(r.limits, { min: 64, max: 4096, out: 8192 }), short(r.limits));
        const row = r.settings.find((s) => s.node === "sr" && s.input === "creativity");
        check("Creativity: one row on the upscale node, 0 to 8 in whole steps, 4 by default", r.settings.length === 1 && !!row && row.label === "Creativity"
            && eq(row.spec, ["INT", { default: 4, min: 0, max: 8, step: 1 }]), short(r.settings));
        check("needsPack kept for both node types", r.needsPack && /kandinsky-imagesr/.test(r.needsPack.LoadKandinskyImageSR) && r.needsPack.KandinskyImageSRUpscale === r.needsPack.LoadKandinskyImageSR, short(r.needsPack));
        check("listed among the shipped recipes as itself", !!(await recipes.list(RECIPES)).find((x) => x.id === ID && x.source === "builtin" && x.task === "upscale" && x.kind === "comfy"));
    });

    await section("3. factorValue: the word for each factor, a number where a recipe has no words", async () => {
        const r = norm(raw);
        check("1, 2, 4 go as x1, x2, x4", C.factorValue(r, 1) === "x1" && C.factorValue(r, 2) === "x2" && C.factorValue(r, 4) === "x4");
        const rtx = norm(rawFile("rtx_vsr_local"));
        check("RTX Video Super Resolution's factor stays a number (no words in its recipe)", C.factorValue(rtx, 2) === 2 && C.factorValue(rtx, 3) === 3 && rtx.factor.values === undefined, short(rtx.factor));
        check("no recipe or no factor: the number itself", C.factorValue(null, 2) === 2 && C.factorValue({}, 4) === 4 && C.factorValue({ factor: { values: { constructor: "x" } } }, 2) === 2);
    });

    await section("4. the whole picture: the word and the Creativity row written, the recipe's graph untouched", async () => {
        const r = norm(raw);
        const before = JSON.stringify(r.prompt);
        const ref = { filename: "pic.png", subfolder: "inpaint_canvas", type: "input" };
        const p = C.wholePicturePrompt(r, ref, 4, { 1: { value: 7, target: `${ID}/sr:creativity` } });
        check("scale x4, creativity 7", p.sr.inputs.scale === "x4" && p.sr.inputs.creativity === 7, short(p.sr.inputs));
        check("the canvas node loads the stored picture, a PreviewImage on sr:0", p.canvas.class_type === "InpaintCanvasLoadRef" && JSON.parse(p.canvas.inputs.ref).filename === "pic.png"
            && Object.values(p).some((n) => n.class_type === "PreviewImage" && eq(n.inputs.images, ["sr", 0])), short(p.canvas));
        const p1 = C.wholePicturePrompt(r, ref, 1, null);
        check("1× goes as x1, the graph's own Creativity (4) without a row value", p1.sr.inputs.scale === "x1" && p1.sr.inputs.creativity === 4, short(p1.sr.inputs));
        const pn = C.wholePicturePrompt(r, ref, null, null);
        check("no factor: the graph's own x2", pn.sr.inputs.scale === "x2");
        check("the recipe's own graph is unchanged", JSON.stringify(r.prompt) === before);
        check("wholePictureClasses: the pack's two nodes beside the loader of the picture",
            eq(C.wholePictureClasses(r), ["ImageFromBatch", "InpaintCanvasLoadRef", "KandinskyImageSRUpscale", "LoadKandinskyImageSR", "PreviewImage"]), short(C.wholePictureClasses(r)));
        check("no refusal of the graph's shape", !C.wholePictureRefusal(r), C.wholePictureRefusal(r));
    });

    await section("5. the selection's run writes the factor through the same factorValue (host_queue.js)", async () => {
        const src = fs.readFileSync(path.join(ROOT, "renderer", "editor", "host_queue.js"), "utf8");
        check("queueGenerate writes comfyprompt.factorValue(r, factor) into the recipe's factor.input", /node\.inputs\[r\.factor\.input\.slice\(at \+ 1\)\] = comfyprompt\.factorValue\(r, factor\)/.test(src));
    });

    await section("6. a server without the pack: one line that names it, nothing installed", async () => {
        const r = norm(raw);
        const t = C.lacksNodesText(r, ["LoadKandinskyImageSR", "KandinskyImageSRUpscale"]);
        check("the missing types, then the pack once with its Registry id and the restart",
            t === "The server lacks these node types: LoadKandinskyImageSR, KandinskyImageSRUpscale. Install the node pack Kandinsky ImageSR 2.0 (Comfy Registry id kandinsky-imagesr) on that ComfyUI, then restart it.", t);
        check("another missing type alone reads as before", C.lacksNodesText(r, ["InpaintCanvas"]) === "The server lacks these node types: InpaintCanvas.");
        const both = C.lacksNodesText({ needsVersion: { A: "0.48" }, needsPack: { B: "B pack" } }, ["A", "B"]);
        check("a version and a pack in one line", both === "The server lacks these node types: A, B. This recipe needs ComfyUI 0.48 or newer. Install the node pack B pack on that ComfyUI, then restart it.", both);
        check("a recipe without needsPack and an inherited name read as before", C.lacksNodesText({}, ["toString"]) === "The server lacks these node types: toString."
            && C.lacksNodesText({ needsPack: {} }, ["constructor"]) === "The server lacks these node types: constructor.");
        const shell = fs.readFileSync(path.join(ROOT, "renderer", "shell_generate.js"), "utf8");
        const up = fs.readFileSync(path.join(ROOT, "renderer", "editor", "host_upscale.js"), "utf8");
        check("the Upscale dialog's note and the whole-picture run say the same line", /comfyprompt\.lacksNodesText\(r, lacks\)/.test(shell) && /comfyprompt\.lacksNodesText\(r, missing\)/.test(up));
    });

    await section("7. factor.values in other shapes (normalize)", async () => {
        const base = clone(raw);
        const odd = norm({ ...base, factor: { default: 2, min: 1, max: 4, values: { 1: "x1", 2: "x2", 3: { no: 1 }, 4: "x4", zero: "x0" }, input: "sr|scale" } });
        check("no steps given: the factors with a word, a value that is no word or number dropped", eq(odd.factor.steps, [1, 2, 4]) && eq(odd.factor.values, { 1: "x1", 2: "x2", 4: "x4" }), short(odd.factor));
        const fewer = norm({ ...base, factor: { default: 3, min: 1, max: 4, steps: [1, 3, 4], values: { 1: "x1", 2: "x2", 4: "x4" }, input: "sr|scale" } });
        check("a step without its word is dropped, and a default not offered falls to the first step", eq(fewer.factor.steps, [1, 4]) && fewer.factor.default === 1, short(fewer.factor));
        const none = norm({ ...base, factor: { default: 2, min: 1, max: 4, values: "x2", input: "sr|scale" } });
        check("values that hold no factor: dropped, the factor goes as a number", none.factor.values === undefined && none.factor.steps === null && C.factorValue(none, 2) === 2, short(none.factor));
        const nostep = norm({ ...base, factor: { default: 2, min: 1, max: 4, steps: [3], values: { 1: "x1" }, input: "sr|scale" } });
        check("words for none of the steps: no steps left, the words dropped too", nostep.factor.values === undefined && nostep.factor.steps === null, short(nostep.factor));
    });

    await section("8. detach (a Comfy Cloud copy) names the graph's factor as a number", async () => {
        const r = norm(raw);
        const { notes } = recipes.detach(r);
        check("the note reads 2×, not x2×", notes.length === 1 && notes[0] === "the Comfy Cloud copy runs at the factor its graph holds (2×); change it in its graph", short(notes));
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed} of ${results.length} checks passed`);
    try { fs.rmSync(USERDATA, { recursive: true, force: true }); } catch { /* a temp folder */ }
    console.log(passed === results.length ? "PASS" : "FAIL");
    process.exitCode = passed === results.length ? 0 : 1;
}

main().catch((err) => { console.error(err); console.log("FAIL"); process.exitCode = 1; });

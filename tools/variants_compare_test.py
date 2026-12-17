"""Compare, variant-aware and without / with a layer (CLAUDE.md item 60 V4, docs/PLAN_VARIANTS.md §6.6).

No ComfyUI, no provider: sets are made from result layers painted in plain colours and joined (`joinAsVariants`), as in
tools/variants_row_test.py. Each side of a Compare is a pass of the stack walks' rule (`compareSide`, `passShows`); every
step reads a side through `withCompareSide` (the same call the screen's two passes make) and holds it, byte for byte, to
the picture rendered with the right layers shown or hidden: A / B of two variants of one set keep another area's result
in the picture (a mixed pair does not); without / with of a filter layer and of an `image` layer with its colour match,
with a colour-matched layer above each (its statistics read what is below it: a cache taken from the other side would
show). Then the screen's pixels left and right of the divider, B following Alt+, / Alt+. with A held, the labels, one
Compare at a time with the divider's place kept, Esc, the peek over both, the buttons and the menus, the refusals and the
words, the MCP command's off, a side's layer removed, and the snap targets of each mode.

    python tools/variants_compare_test.py

Start the app first: ./node_modules/.bin/electron . --remote-debugging-port=9555 --no-comfy
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdp import session  # noqa: E402

HELPERS = """
const byId = (id) => ed.layers.find((l) => l.id === id);
const COLORS = { red: [230, 20, 20], green: [20, 200, 40], blue: [30, 40, 230], grey: [128, 128, 128], yellow: [230, 220, 20] };
const W = 800, H = 500;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// a layer of one colour at a box, with a history entry of its own (what a run leaves)
const mk = (name, color, box = [300, 150, 200, 150], { kind = "result" } = {}) => {
    const [x, y, w, h] = box;
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d"); g.fillStyle = "rgb(" + COLORS[color].join(",") + ")"; g.fillRect(0, 0, w, h);
    const l = ed.addLayer({ name, kind, px: ed.pixels.Layer.fromCanvas(c), x, y, w, h, ref: null, dirty: true });
    if (kind === "result") ed.history.push({ name, layerId: l.id, ref: { filename: "variants_cmp_" + l.id + ".png", subfolder: "inpaint_canvas", type: "input" }, x, y, w, h, seed: 100 + ed.history.length, mode: "api", prompt: "prompt of " + name });
    return l;
};
// a set of three on one box: red (1), green (2), blue (3, shown)
const mkSet = (box) => {
    const a = mk("R1", "red", box), b = mk("R2", "green", box), c = mk("R3", "blue", box);
    const id = ed.joinAsVariants([a, b, c]);
    if (typeof id !== "string") throw new Error("join: " + ed.status);
    return { id, a, b, c };
};
const shownOf = (set) => ed.layers.find((l) => l.vset === set && l.vshown) || null;
const near = (a, b) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= 4);
const key = (code, opts = {}) => window.dispatchEvent(new KeyboardEvent("keydown", { key: code === "Comma" ? "," : code === "Period" ? "." : code, code, altKey: code === "Comma" || code === "Period", bubbles: true, cancelable: true, ...opts }));
const check = (ok, what, got) => { if (!ok) throw new Error(what + (got === undefined ? "" : ": " + JSON.stringify(got))); };
const bytesOf = (c) => c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data.slice();
const flat = () => bytesOf(ed.flattenToCanvas({ forRun: true }));
const side = (s) => ed.withCompareSide(s, () => flat());
const differ = (a, b) => { if (!a || !b) return -1; if (a.length !== b.length) return -2; let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
// a gradient base, so that a colour match has something to match
const fresh = async () => {
    await run("close_document", { doc: window.__vr, force: true }).catch(() => null);
    const d = await run("new_document");
    window.__vr = d.id;
    const e = ednow(d.id);
    host.shell.activate(e);
    await run("new_canvas", { doc: d.id, width: W, height: H });
    const base = document.createElement("canvas"); base.width = W; base.height = H;
    const x = base.getContext("2d");
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#d08060"); g.addColorStop(1, "#204070");
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    Object.defineProperty(base, "naturalWidth", { value: W }); Object.defineProperty(base, "naturalHeight", { value: H });
    await e.setBase({ filename: "compare_test.png", subfolder: "inpaint_canvas", type: "input" }, base, { keepLayers: false });
    return e;
};
// the screen settled, then the colour of the screen's pixel over image point (ix, iy)
const settle = async () => { for (let i = 0; i < 6; i++) { ed.sceneSig = null; ed.draw(); await wait(30); if (!ed._pyramidPending) break; } await ed.mipsSettled(); ed.hover = null; ed.sceneSig = null; ed.draw(); };
const screenAt = (ix, iy) => {
    const [sx, sy] = ed.imageToScreen(ix, iy);
    const d = ed.canvas.getContext("2d").getImageData(Math.round(sx), Math.round(sy), 1, 1).data;
    return [d[0], d[1], d[2]];
};
const splitAt = (ix) => { ed.compare.split = ed.imageToScreen(ix, 0)[0] / ed.canvas.width; };
"""

STEPS = [
    ("setup", """
window.__vr = null;
return 1;
"""),
    # §6.6 A / B, variant-aware: both sides of one set leave the other area's result in the picture
    ("results_two_variants_keep_the_other_area", HELPERS + """
ed = await fresh();
const other = mk("Other", "yellow", [20, 20, 120, 100]);
const s = mkSet([300, 150, 200, 150]);
const row = shownOf(s.id);
// the pictures each side has to be: variant 3 shown (B), variant 2 shown (A), and variant 2 alone among the results
const refB = flat();
ed.showVariant(row, byId(s.b.id));
const refA = flat();
other.visible = false; ed.visibilityChanged();
const refAalone = flat();
other.visible = true; ed.visibilityChanged();
ed.showVariant(shownOf(s.id), byId(s.c.id));
check(differ(refA, refB) > 0 && differ(refA, refAalone) > 0, "the references do not differ: the test proves nothing", [differ(refA, refB), differ(refA, refAalone)]);
// the History header's button with the set's row active: the variant before the shown one (2) and the shown one (3)
ed.activeLayerId = shownOf(s.id).id;
ed.compareBtn.click();
check(ed.compare && ed.compare.mode === "results" && ed.compare.a === s.b.id && ed.compare.b === s.c.id, "toggleCompare on a set's row", ed.compare);
check(ed.compareBtn.classList.contains("ipc-on"), "the History button is not on");
check(ed.compareSide("a").local === s.id && ed.compareSide("b").local === s.id, "compareLocal", ed.compareSide("a"));
const sa = side("a"), sb = side("b");
const out = { a: differ(sa, refA), b: differ(sb, refB), aAlone: differ(sa, refAalone) };
check(out.a === 0 && out.b === 0, "a side is not the picture with its variant shown", out);
check(!ed.compareShow && !ed.compareHide && !ed.compareLocal, "a side's pass left its fields behind");
check(flat().every((v, i) => v === refB[i]), "the picture after the sides is not the picture");
const [la, lb] = ed.compareLabels();
check(/^A · .+, variant 2$/.test(la) && /^B · .+, variant 3$/.test(lb), "the labels", [la, lb]);
// the screen: variant 2 left of the divider, variant 3 right of it, the other area's result on side A
ed.fitView(); splitAt(400); await settle();
out.screen = { left: screenAt(340, 225), right: screenAt(460, 225), other: screenAt(80, 70) };
check(near(out.screen.left, COLORS.green) && near(out.screen.right, COLORS.blue) && near(out.screen.other, COLORS.yellow), "the screen's sides", out.screen);
window.__cmp = { set: s.id, a: s.a.id, b: s.b.id, c: s.c.id, other: other.id, refAalone: null };
return out;
"""),
    # B follows the switch, A held; a step never lands on A's variant; a mixed pair hides every other result
    ("b_follows_the_switch", HELPERS + """
const S = window.__cmp;
check(ed.compare && ed.compare.a === S.b, "the compare of the step before is gone", ed.compare);
ed.activeLayerId = shownOf(S.set).id;
key("Period");
check(shownOf(S.set).id === S.a && ed.compare.b === S.a && ed.compare.a === S.b, "Alt+. : B did not follow to variant 1", ed.compare);
key("Period");   // 2 is A's: skipped to 3
check(shownOf(S.set).id === S.c && ed.compare.b === S.c, "Alt+. did not skip A's variant", { shown: shownOf(S.set).vno, b: ed.compare.b });
key("Comma");    // 2 is A's: skipped to 1
check(shownOf(S.set).id === S.a && ed.compare.b === S.a, "Alt+, did not skip A's variant", { shown: shownOf(S.set).vno });
await settle();
const scr = { left: screenAt(340, 225), right: screenAt(460, 225) };
check(near(scr.left, COLORS.green) && near(scr.right, COLORS.red), "the screen after the switch", scr);
// side B is the picture with variant 1 shown
check(differ(side("b"), flat()) === 0, "side B is not the picture as it is");
// the row's ◀ steps B too
ed.renderLayers();
ed.layerList.querySelector('[data-layer="' + shownOf(S.set).id + '"] .ipc-vstep').click();
check(shownOf(S.set).id === S.c && ed.compare.b === S.c, "◀ on the row: B", { shown: shownOf(S.set).vno });
// a mixed pair (Ctrl+click the other area's entry for A): every result but the sides hidden
ed.setCompare("a", ed.history.find((h) => h.layerId === S.other));
check(ed.compare.a === S.other && ed.compare.b === S.c && !ed.compareSide("a").local, "the mixed pair", ed.compare);
const row = shownOf(S.set);
row.visible = false; ed.visibilityChanged();
const refOther = flat();
row.visible = true; ed.visibilityChanged();
check(differ(side("a"), refOther) === 0, "a mixed pair's side A is not the other result alone");
ed.endCompare();
check(!ed.compare && !ed.compareBtn.classList.contains("ipc-on"), "endCompare");
return { ok: true };
"""),
    # §6.6 without / with: a filter layer, the layers above it stay (a colour-matched one reads what is below it)
    ("without_with_a_filter_layer", HELPERS + """
ed = await fresh();
const P = await run("add_paint_layer", { name: "Paint", doc: window.__vr });
await run("draw_shape", { kind: "rectangle", x: 100, y: 80, w: 260, h: 200, fill_color: "#ff2010", layer: P.id, doc: window.__vr });
const F = await run("add_filter", { type: "blur", params: { radius: 4 }, doc: window.__vr });
const M = await run("add_paint_layer", { name: "Matched", doc: window.__vr });
await run("draw_shape", { kind: "rectangle", x: 250, y: 180, w: 220, h: 160, fill_color: "#30c040", layer: M.id, doc: window.__vr });
await run("set_layer", { layer: M.id, match: 100, match_source: "surroundings", doc: window.__vr });
const refWith = flat();
await run("set_layer", { layer: F.id, visible: false, doc: window.__vr });
const refWithout = flat();
await run("set_layer", { layer: F.id, visible: true, doc: window.__vr });
check(differ(refWith, refWithout) > 0, "hiding the filter changed nothing: the test proves nothing");
// the view bar's button, the filter layer active; the screen drawn first so its caches are warm for both sides
ed.activeLayerId = F.id;
ed.compareLayerBtn.click();
check(ed.compare && ed.compare.mode === "layer" && ed.compare.id === F.id && ed.compareLayerBtn.classList.contains("ipc-toggle-on"), "the view bar's button", ed.compare);
ed.fitView(); await settle();
const out = { a: differ(side("a"), refWithout), b: differ(side("b"), refWith) };
check(out.a === 0 && out.b === 0, "a side is not the picture without / with the filter", out);
const n = byId(F.id).name;
check(JSON.stringify(ed.compareLabels()) === JSON.stringify(["Without · " + n, "With · " + n]), "the labels", ed.compareLabels());
// again with the sides read in the other order (no cache of one side taken by the other)
const out2 = { b: differ(side("b"), refWith), a: differ(side("a"), refWithout) };
check(out2.a === 0 && out2.b === 0, "the sides read in the other order", out2);
ed.compareLayerBtn.click();
check(!ed.compare && !ed.compareLayerBtn.classList.contains("ipc-toggle-on"), "the view bar's button again did not end it");
window.__cmpF = { P: P.id, F: F.id, M: M.id };
return { out, out2 };
"""),
    # without / with an `image` layer with its colour match, a matched layer above it (the Realism Pass layer's kind)
    ("without_with_an_image_layer_with_match", HELPERS + """
ed = await fresh();
const I = mk("Pass", "red", [120, 90, 300, 220], { kind: "image" });
await run("set_layer", { layer: I.id, match: 100, match_source: "surroundings", doc: window.__vr });
const M = await run("add_paint_layer", { name: "Matched above", doc: window.__vr });
await run("draw_shape", { kind: "rectangle", x: 330, y: 200, w: 260, h: 180, fill_color: "#3050e0", layer: M.id, doc: window.__vr });
await run("set_layer", { layer: M.id, match: 100, match_source: "surroundings", doc: window.__vr });
check(byId(I.id).kind === "image" && byId(I.id).match && byId(I.id).match.strength === 100, "the image layer's match", byId(I.id).match);
const refWith = flat();
await run("set_layer", { layer: I.id, visible: false, doc: window.__vr });
const refWithout = flat();
await run("set_layer", { layer: I.id, visible: true, doc: window.__vr });
check(differ(refWith, refWithout) > 0, "hiding the image layer changed nothing");
// the layer menu's entry
ed.openLayerMenu(byId(I.id), null);
const fly = document.querySelector(".ipc-flyout");
const entry = fly && [...fly.querySelectorAll("button")].find((b) => /Compare without this layer/.test(b.textContent));
check(!!entry, "the layer menu has no Compare without this layer", fly && fly.textContent);
entry.click();
ed.closeFlyout();
check(ed.compare && ed.compare.mode === "layer" && ed.compare.id === I.id, "the menu's entry", ed.compare);
ed.fitView(); await settle();
const out = { a: differ(side("a"), refWithout), b: differ(side("b"), refWith) };
check(out.a === 0 && out.b === 0, "a side is not the picture without / with the image layer", out);
// the screen: the matched layer above is drawn on both sides (Q15: the whole picture without that one layer)
splitAt(460);
await settle();
const scr = { aboveLeft: screenAt(400, 300), aboveRight: screenAt(560, 300), passLeft: screenAt(200, 150), base: null };
check(!near(scr.aboveLeft, scr.passLeft), "side A shows the pass layer", scr);
ed.endCompare();
return { out, scr };
"""),
    # the words, the refusals, one Compare at a time, the divider kept, Esc, the peek, the menus, MCP's off, a layer gone
    ("refusals_words_esc_peek_and_menus", HELPERS + """
ed = await fresh();
const P = mk("Paint", "red", [100, 80, 200, 150], { kind: "paint" });
const R = mk("Ref", "green", [500, 80, 120, 100], { kind: "paint" });
R.role = "reference";
const s = mkSet([300, 250, 200, 150]);
const r4 = mk("R4", "yellow", [20, 300, 100, 100]);
// a reference is refused, with no Compare started
check(ed.compareLayer(byId(R.id)) === false && !ed.compare && /not part of the picture/.test(ed.status), "a reference", ed.status);
// (a reference has no row in the layer list, so no layer menu: its own list)
// a hidden layer: started, with the word
P.visible = false; ed.visibilityChanged();
check(ed.compareLayer(byId(P.id)) && /Paint is hidden: both sides are the same/.test(ed.status), "a hidden layer's word", ed.status);
check(differ(side("a"), side("b")) === 0, "a hidden layer's sides differ");
P.visible = true; ed.visibilityChanged();
// the divider's place, kept from one Compare to the next; one Compare at a time
ed.compare.split = 0.3;
ed.activeLayerId = r4.id;
ed.toggleCompare();
check(ed.compare.mode === "results" && ed.compare.split === 0.3 && ed.compare.a && ed.compare.b, "results after a layer Compare", ed.compare);
check(!ed.compareLayerBtn.classList.contains("ipc-toggle-on") && ed.compareBtn.classList.contains("ipc-on"), "the buttons");
check(ed.compare.a === shownOf(s.id).id && ed.compare.b === r4.id, "the two newest result rows (no hidden member)", ed.compare);
ed.endCompare();
check(ed._compareSplit === 0.3, "the divider's place not kept");
ed.compareLayer(byId(P.id));
check(ed.compare.split === 0.3, "the divider's place in the next Compare", ed.compare);
// Esc ends it
key("Escape", { altKey: false });
check(!ed.compare && /Compare ended/.test(ed.status), "Esc", ed.status);
// the peek wins over a Compare while it lasts: the base alone on the screen, the Compare back after it
ed.compareLayer(byId(P.id));
ed.fitView(); splitAt(200); await settle();
const before = { left: screenAt(150, 150), right: screenAt(250, 150) };
ed.peekBase = true; await settle();
const peek = { left: screenAt(150, 150), right: screenAt(250, 150) };
ed.peekBase = false; await settle();
const after = { left: screenAt(150, 150), right: screenAt(250, 150) };
check(near(before.right, COLORS.red) && !near(before.left, COLORS.red), "the Compare's sides on the screen", before);
check(!near(peek.right, COLORS.red) && near(peek.left, before.left), "the peek did not win", peek);
check(near(after.right, COLORS.red) && ed.compare, "the Compare after the peek", after);
// the set's row menu: Compare variants
ed.openLayerMenu(shownOf(s.id), null);
const vm = document.querySelector(".ipc-flyout");
const cv = vm && [...vm.querySelectorAll("button")].find((b) => /Compare variants/.test(b.textContent));
check(!!cv, "the set's menu has no Compare variants", vm && vm.textContent);
cv.click(); ed.closeFlyout();
check(ed.compare.mode === "results" && ed.compare.b === shownOf(s.id).id && byId(ed.compare.a).vno === 2, "Compare variants", ed.compare);
// a without / with of the set's row follows the switch
ed.compareLayer(shownOf(s.id));
ed.showVariant(shownOf(s.id), { step: 1 });
check(ed.compare.mode === "layer" && ed.compare.id === shownOf(s.id).id, "the layer Compare did not follow the switch", ed.compare);
// MCP's compare: off ends a layer Compare (it does not start one of results)
await run("compare", { enabled: false, doc: window.__vr });
check(!ed.compare, "compare enabled:false", ed.compare);
const on = await run("compare", { doc: window.__vr });
check(on.compare && ed.compare.mode === "results", "compare toggled on", on);
await run("compare", { doc: window.__vr });
check(!ed.compare, "compare toggled off");
// a side's layer removed: the Compare ends at the next frame, with a word
ed.compareLayer(byId(P.id));
ed.removeLayers([P.id]);
ed.draw();
await wait(0);
check(!ed.compare && /a layer it showed is gone/.test(ed.status), "a side's layer gone", ed.status);
return { before, peek, after };
"""),
    # snapTargets follows the rule each mode draws by (V0 left it)
    ("snap_targets_follow_the_compare", HELPERS + """
ed = await fresh();
const other = mk("Other", "yellow", [613, 20, 120, 100]);
const hid = mk("Hidden", "grey", [17, 401, 50, 50], { kind: "paint" });
hid.visible = false; ed.visibilityChanged();
const s = mkSet([300, 150, 200, 150]);
const r4 = mk("R4", "green", [41, 41, 60, 60]);
const has = (t, x) => t.x.includes(x);
// two variants of one set: the other area's result counts
ed.activeLayerId = shownOf(s.id).id;
ed.toggleCompare();
check(ed.compareSide("a").local === s.id, "not a local compare");
let t = ed.snapTargets(null, null);
check(has(t, 613) && has(t, 41) && has(t, 300) && !has(t, 17), "local: the targets", t.x);
// two plain results: no other result counts
ed.setCompare("a", ed.history.find((h) => h.layerId === r4.id));
ed.setCompare("b", ed.history.find((h) => h.layerId === other.id));
t = ed.snapTargets(null, null);
check(has(t, 613) && has(t, 41) && !has(t, 300) && !has(t, 17), "plain pair: the targets", t.x);
// without / with: every shown layer
ed.compareLayer(r4);
t = ed.snapTargets(null, null);
check(has(t, 613) && has(t, 41) && has(t, 300) && !has(t, 17), "layer: the targets", t.x);
ed.endCompare();
return { ok: true };
"""),
]

CLEANUP = """
try { await run("close_document", { doc: window.__vr, force: true }); } catch (_) { /* gone */ }
return "ok";
"""

PRE = """(async () => {
    const commands = window.__cmds.commands, host = window.__host;
    const run = (n, a) => commands.run(n, a || {});
    const ednow = (id) => host.editors().find((e) => e.node.id === id);
    const doc = window.__vr;
    let ed = doc != null ? ednow(doc) : null;
    %s
})()"""


async def run_all(c):
    await c.eval("(async () => { window.__cmds = await import('./commands.js'); window.__host = (await import('./editor/host.js')).host; window.__vr = null; await import('./shell.js'); return 1; })()")
    ok = True
    only = set(filter(None, os.environ.get("SCUMBLE_VARIANTS_ONLY", "").split(",")))
    for name, body in list(STEPS) + [("cleanup", CLEANUP)]:
        if only and name not in only and name not in ("setup", "cleanup"):
            continue
        try:
            res = await c.eval(PRE % body, timeout=300)
            print("[ok] %s: %s" % (name, json.dumps(res)[:600]))
        except Exception as err:  # noqa: BLE001
            ok = False
            print("[FAIL] %s: %s" % (name, err))
            if name != "cleanup":
                try:
                    await c.eval(PRE % CLEANUP, timeout=60)
                except Exception:  # noqa: BLE001
                    pass
            break
    for level, text in (await c.logs())[-15:]:
        if level == "error":
            print("  console error:", text[:220])
    print("PASS" if ok else "FAIL")
    return ok


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(0 if asyncio.run(session(run_all)) else 1)

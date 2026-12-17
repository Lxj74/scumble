"""Variants of a result layer, the row and its operations (CLAUDE.md item 60 V3, docs/PLAN_VARIANTS.md §6.1-6.4, §6.7).

No ComfyUI, no provider: the sets are made from result layers painted in plain colours and joined (`joinAsVariants`), with
history entries of their own. One set is one row with "k/n"; the hidden members are no rows; the switch by the row's
buttons and Alt+, / Alt+. hands the shared fields on and is one undo step per run of switches, ended by an undo, a redo
or any other step; every operation of the §6.3 table on a set's row (delete, keep / discard / split / join from the menu,
merge down of and into a set, merge selected, duplicate, the moves, the eye, show all, solo, lock, clip, the role, a
group); the history panel's marks, its thumbnail click and its Discard; the PSD and the ORA of a document with a set hold
the row once, as the variant shown.

    python tools/variants_row_test.py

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
// a result layer of one colour at a box, with a history entry of its own (what a run leaves)
const mk = (name, color, box = [100, 80, 200, 150], { kind = "result" } = {}) => {
    const [x, y, w, h] = box;
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d"); g.fillStyle = "rgb(" + COLORS[color].join(",") + ")"; g.fillRect(0, 0, w, h);
    const l = ed.addLayer({ name, kind, px: ed.pixels.Layer.fromCanvas(c), x, y, w, h, ref: null, dirty: true });
    ed.history.push({ name, layerId: l.id, ref: { filename: "variants_row_" + l.id + ".png", subfolder: "inpaint_canvas", type: "input" }, x, y, w, h, seed: 100 + ed.history.length, mode: "api", prompt: "prompt of " + name });
    return l;
};
// a set of three on one box: red (1), green (2), blue (3, shown)
const mkSet = (box) => {
    const a = mk("R1", "red", box), b = mk("R2", "green", box), c = mk("R3", "blue", box);
    const id = ed.joinAsVariants([a, b, c]);
    if (typeof id !== "string") throw new Error("join: " + ed.status);
    return { id, a, b, c, members: () => ed.layers.filter((l) => l.vset === id) };
};
const shownOf = (set) => ed.layers.find((l) => l.vset === set && l.vshown) || null;
const together = (set) => {
    const idx = ed.layers.map((l, i) => (l.vset === set ? i : -1)).filter((i) => i >= 0);
    return idx.length > 1 && idx[idx.length - 1] - idx[0] === idx.length - 1 && ed.layers[idx[idx.length - 1]].vshown;
};
const rowsInPanel = () => [...ed.layerList.querySelectorAll(".ipc-layer[data-layer]")].map((r) => r.dataset.layer);
// the colour of a layer's middle pixel
const mid = (l) => { const d = l.px.readRect(l.px.width >> 1, l.px.height >> 1, 1, 1).data; return [d[0], d[1], d[2]]; };
const near = (a, b) => a && b && a.every((v, i) => Math.abs(v - b[i]) <= 3);
const key = (code, opts = {}) => window.dispatchEvent(new KeyboardEvent("keydown", { key: code === "Comma" ? "," : ".", code, altKey: true, bubbles: true, cancelable: true, ...opts }));
const fresh = async () => {
    for (const l of [...ed.layers]) if (l.locked) l.locked = false;
    ed.layers = []; ed.groups = []; ed.history = []; ed.activeLayerId = null; ed.layerSel = new Set(); ed._solo = null;
    ed.undoHistory.clear();
    ed.renderLayers(); ed.renderHistory();
};
const check = (ok, what, got) => { if (!ok) throw new Error(what + (got === undefined ? "" : ": " + JSON.stringify(got))); };
"""

STEPS = [
    ("setup", """
const d = await run("new_document");
window.__vr = d.id;
const e = ednow(d.id);
host.shell.activate(e);
await run("new_canvas", { doc: d.id, width: 800, height: 500 });
return { doc: d.id, tiles: !!e.tileMode };
"""),
    # §6.1: one row, k/n, the hidden members no rows, no kind switch on the set's row
    ("one_row_with_k_of_n", HELPERS + """
await fresh();
const plain = mk("Plain", "grey", [0, 0, 80, 80]);
const s = mkSet();
ed.renderLayers();
const rows = rowsInPanel();
check(rows.length === 2 && rows.includes(s.c.id) && rows.includes(plain.id), "rows", rows);
check(ed.rowLayers().length === 2, "rowLayers", ed.rowLayers().length);
const row = ed.layerList.querySelector('[data-layer="' + s.c.id + '"]');
const count = row.querySelector(".ipc-vcount");
check(count && count.textContent === "3/3", "the count", count && count.textContent);
check(!row.querySelector("select.ipc-kindsel"), "the set's row has a kind switch");
check(/seed/.test(count.title) && /Alt\\+,/.test(count.title), "the count's tooltip", count.title);
check(!!ed.layerList.querySelector('[data-layer="' + plain.id + '"] select.ipc-kindsel'), "the plain row lost its kind switch");
check(ed.selectedLayers().every((l) => !ed.isHiddenVariant(l)), "a hidden member is selected");
return { rows, count: count.textContent };
"""),
    # §6.2: the buttons and the keys, the shared fields handed on, one undo step per run of switches, ended by an undo / a
    # redo / any other step
    ("switch_keys_and_merged_undo", HELPERS + """
await fresh();
const plain = mk("Plain", "grey", [0, 0, 80, 80]);
const s = mkSet();
const row0 = shownOf(s.id);
row0.opacity = 0.5; row0.blend = "multiply"; row0.name = "My result";
ed.activeLayerId = row0.id; ed.renderLayers();
const u0 = ed.undo.length;
// ◀ on the row: variant 2
ed.layerList.querySelector('[data-layer="' + row0.id + '"] .ipc-vstep').click();
let sh = shownOf(s.id);
check(sh.id === s.b.id, "◀ did not show variant 2", sh.vno);
check(sh.opacity === 0.5 && sh.blend === "multiply" && sh.name === "My result" && sh.visible, "the shared fields", { o: sh.opacity, b: sh.blend, n: sh.name, v: sh.visible });
check(!byId(s.c.id).visible && together(s.id), "the old one hidden, the block together");
check(ed.activeLayerId === s.b.id, "the active row follows");
// Alt+, then Alt+. (and Alt+. again: wraps to 1)
key("Comma");
check(shownOf(s.id).id === s.a.id, "Alt+, did not step back", shownOf(s.id).vno);
key("Period"); key("Period"); key("Period");
check(shownOf(s.id).id === s.a.id, "Alt+. x3 did not wrap round to 1", shownOf(s.id).vno);
check(ed.undo.length === u0 + 1, "five switches are not one undo step", ed.undo.length - u0);
check(/Show variant/.test(ed.undo[ed.undo.length - 1].label), "the step's label", ed.undo[ed.undo.length - 1].label);
// AltGr (Ctrl+Alt) and a plain layer active: nothing
key("Period", { ctrlKey: true });
check(shownOf(s.id).id === s.a.id, "Ctrl+Alt+. switched");
ed.activeLayerId = plain.id;
key("Period");
check(shownOf(s.id).id === s.a.id && /no variants/.test(ed.status), "Alt+. on a plain layer", ed.status);
ed.activeLayerId = shownOf(s.id).id;
// the undo takes the whole run back: variant 3 with the fields
await run("undo", { doc });
sh = shownOf(s.id);
check(sh.id === s.c.id && sh.opacity === 0.5 && sh.name === "My result", "the undo did not go back to variant 3", sh && sh.vno);
check(ed.undo.length === u0, "the undo stack after the undo", ed.undo.length - u0);
// ... and ends the merge: the next switch is a step of its own
ed.showVariant(sh, { step: 1 });
check(ed.undo.length === u0 + 1, "a switch after the undo pushed no step", ed.undo.length - u0);
ed.showVariant(shownOf(s.id), { step: 1 });
check(ed.undo.length === u0 + 1, "the next switch was not merged", ed.undo.length - u0);
// a redo ends it too
await run("undo", { doc }); await run("redo", { doc });
const afterRedo = ed.undo.length;
ed.showVariant(shownOf(s.id), { step: 1 });
check(ed.undo.length === afterRedo + 1, "a switch after a redo was merged", ed.undo.length - afterRedo);
// any other step ends it
ed.pushUndo({ kind: "layers", label: "Something else" });
const other = ed.undo.length;
ed.showVariant(shownOf(s.id), { step: 1 });
check(ed.undo.length === other + 1, "a switch after another step was merged", ed.undo.length - other);
// locked: refused
shownOf(s.id).locked = true;
const before = shownOf(s.id).id;
key("Period");
check(shownOf(s.id).id === before && /locked/.test(ed.status), "a locked set switched", ed.status);
shownOf(s.id).locked = false;
return { status: ed.status, steps: ed.undo.length - u0 };
"""),
    # §6.3: delete, keep / discard / split / join from the menu, duplicate
    ("delete_menu_and_duplicate", HELPERS + """
await fresh();
const plain = mk("Plain", "grey", [0, 0, 80, 80]);
let s = mkSet();
const n0 = ed.layers.length;
// delete the row: the whole set
ed.activeLayerId = shownOf(s.id).id;
ed.removeLayer(shownOf(s.id).id);
check(ed.layers.length === n0 - 3 && !ed.layers.some((l) => l.vset), "delete took not the whole set", ed.layers.length);
check(/3 variants/.test(ed.status), "the delete's words", ed.status);
await run("undo", { doc });
check(s.members().length === 3 && together(s.id), "the undo of the delete");
// removeLayers with the row and the plain layer
ed.removeLayers([shownOf(s.id).id, plain.id]);
check(ed.layers.length === 0, "removeLayers left layers", ed.layers.length);
check(/2 layers deleted with 2 hidden variants/.test(ed.status), "removeLayers' words", ed.status);
await run("undo", { doc });
check(ed.layers.length === n0 && together(s.id), "the undo of removeLayers");
// the menu of a set's row: keep, discard, split
const flyButtons = () => (ed.flyout ? [...ed.flyout.el.querySelectorAll("button")] : []);
const menu = (l) => { ed.renderLayers(); ed.openLayerMenu(l, { clientX: 10, clientY: 10, preventDefault() {} }); return flyButtons().map((b) => b.textContent.trim()); };
const labels = menu(shownOf(s.id));
ed.closeFlyout();
check(["Keep this variant", "Discard this variant", "Split into layers"].every((t) => labels.some((x) => x.includes(t))), "the set's menu", labels);
ed.discardVariant(shownOf(s.id));
check(s.members().length === 2 && shownOf(s.id).id === s.b.id, "discard: variant 2 is not shown", shownOf(s.id) && shownOf(s.id).vno);
await run("undo", { doc });
ed.keepVariant(shownOf(s.id));
check(!ed.layers.some((l) => l.vset) && ed.layers.length === n0 - 2, "keep", ed.layers.length);
await run("undo", { doc });
ed.splitVariants(shownOf(s.id));
check(!ed.layers.some((l) => l.vset) && ed.layers.length === n0 && ed.layers.filter((l) => l.visible).length === 2, "split", ed.layers.map((l) => [l.name, l.visible]));
check(rowsInPanel().length === 4, "split: four rows", rowsInPanel().length);
// join from the menu: two result rows selected
const r1 = ed.layers.find((l) => l.name === "R1"), r2 = ed.layers.find((l) => l.name === "R2");
ed.selectLayers([r1.id, r2.id], { active: r2.id });
const jl = menu(r2);
const join = flyButtons().find((b) => /Join 2 layers as variants/.test(b.textContent));
check(!!join, "no Join in the menu of two result rows", jl);
join.click();
check(r1.vset && r1.vset === r2.vset, "the menu's join");
ed.closeFlyout && ed.closeFlyout();
// a plain and a result: no join
await run("undo", { doc });
ed.selectLayers([plain.id, r1.id], { active: r1.id });
plain.kind = "paint";
const pl = menu(r1); ed.closeFlyout();
check(!pl.some((x) => /Join/.test(x)), "Join offered with a paint layer", pl);
// duplicate the shown variant: a plain layer, the set kept
await run("undo", { doc });   // back to the split's before: the set of three
s = { ...s, members: () => ed.layers.filter((l) => l.vset === s.id) };
check(s.members().length === 3, "the set after the undos", s.members().length);
const copy = ed.duplicateLayer(shownOf(s.id));
check(copy && !copy.vset && s.members().length === 3 && together(s.id), "duplicate", copy && copy.vset);
return { labels, joined: jl.filter((x) => /Join/.test(x)) };
"""),
    # §6.3: merge down of the set, into the set, merge selected
    ("merge_down_and_selected", HELPERS + """
await fresh();
const under = mk("Under", "grey", [0, 0, 400, 300]);
const s = mkSet();
const n0 = ed.layers.length;
// the set's row merges into the layer below the block; its hidden members go
ed.activeLayerId = shownOf(s.id).id;
await ed.mergeDown(shownOf(s.id));
check(ed.layers.length === 1 && ed.layers[0].id === under.id, "merge down of the set", ed.layers.map((l) => l.name));
check(near([...under.px.readRect(150, 100, 1, 1).data.slice(0, 3)], COLORS.blue), "the shown variant went in", [...under.px.readRect(150, 100, 1, 1).data]);
check(/2 other variants were dropped/.test(ed.status), "merge down's words", ed.status);
await run("undo", { doc });
check(ed.layers.length === n0 && together(s.id), "the undo of merge down");
// a layer above the set merges into the shown variant; the set keeps its others
const above = mk("Above", "yellow", [120, 100, 40, 40]);
await ed.mergeDown(above);
check(!byId(above.id) && s.members().length === 3 && together(s.id), "merge into the set", s.members().length);
check(near([...shownOf(s.id).px.readRect(40, 40, 1, 1).data.slice(0, 3)], COLORS.yellow), "the layer went into the shown variant", [...shownOf(s.id).px.readRect(40, 40, 1, 1).data]);
await run("undo", { doc });
// merge selected: the set's row and the layer below
const row = shownOf(s.id);
ed.selectLayers([under.id, row.id], { active: row.id });
ed.mergeSelected();
check(ed.layers.filter((l) => !ed.isReference(l)).length === 2 && !ed.layers.some((l) => l.vset), "merge selected", ed.layers.map((l) => l.name));
check(/2 hidden variants dropped/.test(ed.status), "merge selected's words", ed.status);
await run("undo", { doc });
check(s.members().length === 3, "the undo of merge selected");
return { status: ed.status };
"""),
    # §6.3: the moves (step down / up past a block, to top / bottom, a drop), a group
    ("moves_and_groups", HELPERS + """
await fresh();
const low = mk("Low", "grey", [0, 0, 60, 60]);
const s = mkSet();
const high = mk("High", "yellow", [0, 0, 60, 60]);
const order = () => ed.layers.map((l) => (l.vset ? "S" + l.vno + (l.vshown ? "*" : "") : l.name)).join(" ");
check(order() === "Low S1 S2 S3* High", "the start", order());
// Ctrl+[ on the set: below Low, as one block
ed.moveLayer(shownOf(s.id).id, -1, { undo: true });
check(order() === "S1 S2 S3* Low High", "the set one down", order());
// Ctrl+] on Low: past the block's hidden members to above the set? no: Low is above it now; Ctrl+[ on Low steps below the whole block
ed.moveLayer(low.id, -1, { undo: true });
check(order() === "Low S1 S2 S3* High", "Low one down past the block", order());
// Ctrl+] on Low: above the whole set
ed.moveLayer(low.id, +1, { undo: true });
check(order() === "S1 S2 S3* Low High", "Low one up past the block", order());
// Ctrl+] on the set: above High... first above Low
ed.moveLayer(shownOf(s.id).id, +1, { undo: true });
check(order() === "Low S1 S2 S3* High", "the set one up", order());
// High one down: below the whole set
ed.moveLayer(high.id, -1, { undo: true });
check(order() === "Low High S1 S2 S3*", "High one down past the block", order());
// to the bottom and the top
ed.moveLayer(shownOf(s.id).id, 0, { to: "bottom", undo: true }); ed.renderLayers();
check(order() === "S1 S2 S3* Low High", "to the bottom", order());
ed.moveLayer(shownOf(s.id).id, 0, { to: "top", undo: true }); ed.renderLayers();
check(order() === "Low High S1 S2 S3*", "to the top", order());
// a drop of the set's row below Low, and of High below the set's row
ed.dropInLayers({ layer: shownOf(s.id).id }, { layer: low.id }, false);
check(order() === "S1 S2 S3* Low High", "the set dropped below Low", order());
const u = ed.undo.length;
ed.dropInLayers({ layer: high.id }, { layer: shownOf(s.id).id }, false);
check(order() === "High S1 S2 S3* Low", "High dropped below the set's row", order());
// a group of the set's row: every member in it
const g = ed.groupLayersNow([shownOf(s.id)]);
check(g && s.members().every((l) => l.group === g.id), "the group", s.members().map((l) => l.group));
check(together(s.id), "the block in the group");
return { order: order(), steps: ed.undo.length - u };
"""),
    # §6.3: the eye, show all, solo (with a switch during it), lock, clip, the role
    ("eye_solo_lock_clip_role", HELPERS + """
await fresh();
const under = mk("Under", "grey", [0, 0, 400, 300]);
const s = mkSet();
const row = () => shownOf(s.id);
// the eye: the row's
ed.setSelectedFlag(row(), "visible", false);
check(!row().visible && row().vshown && s.members().every((l) => !l.visible), "the eye off");
ed.showAllLayers();
check(row().visible && s.members().filter((l) => l.visible).length === 1, "show all showed hidden variants", s.members().map((l) => l.visible));
// solo another layer, switch during it, end it: the set's eye comes back on its new variant
ed.soloLayers([under]);
check(!row().visible, "the solo left the set shown");
ed.showVariant(row(), 1);
ed.unsolo();
check(row().id === s.a.id && row().visible && s.members().filter((l) => l.visible).length === 1, "the solo's restore", s.members().map((l) => [l.vno, l.vshown, l.visible]));
// solo the set's row
ed.soloLayers([row()]);
check(row().visible && !under.visible && s.members().filter((l) => l.visible).length === 1, "solo of the set");
ed.unsolo();
// lock: handed on at nothing (a locked set does not switch), clip: every member
ed.setLayerClip(row(), true);
check(s.members().every((l) => l.clip), "clip went not to every member", s.members().map((l) => l.clip));
ed.setLayerClip(row(), false);
// the role: refused
const r = ed.setLayerRole(row(), "reference");
check(r === false && (row().role || "none") === "none" && s.members().length === 3 && /Split into layers/.test(ed.status), "the role", ed.status);
ed.activeLayerId = row().id; ed.renderLayers();
const roleLab = [...ed.layerList.querySelectorAll(".ipc-layer.ipc-selected label")].find((x) => /Role/.test(x.textContent));
check(roleLab && roleLab.hidden, "the role select shown on a set's row");
return { status: ed.status };
"""),
    # §6.7: the history panel's marks, a thumbnail click shows that variant, Discard on a member's entry discards it
    ("history_marks_click_and_discard", HELPERS + """
await fresh();
const s = mkSet();
ed.renderHistory();
const items = [...ed.historyList.querySelectorAll(".ipc-hitem")];
const marks = items.map((it) => (it.querySelector(".ipc-hvmark") || {}).textContent || "");
check(marks.filter((m) => /variant \\d of 3/.test(m)).length === 3 && marks.filter((m) => /shown/.test(m)).length === 1, "the marks", marks);
// the entry of R1 (variant 1, hidden): its thumbnail shows it
const it1 = items.find((it) => /R1/.test(it.querySelector("b").textContent));
it1.querySelector("canvas").dispatchEvent(new MouseEvent("click", { bubbles: true }));
check(shownOf(s.id).id === s.a.id && s.members().filter((l) => l.visible).length === 1, "the thumbnail's click", s.members().map((l) => [l.vno, l.vshown, l.visible]));
// its Solo button: R2 shown, every other result row hidden
const it2 = [...ed.historyList.querySelectorAll(".ipc-hitem")].find((it) => /R2/.test(it.querySelector("b").textContent));
const other = mk("Other", "yellow", [500, 300, 60, 60]);
ed.renderHistory();
const it2b = [...ed.historyList.querySelectorAll(".ipc-hitem")].find((it) => /R2/.test(it.querySelector("b").textContent));
it2b.querySelectorAll("button")[0].click();
check(shownOf(s.id).id === s.b.id && shownOf(s.id).visible && !other.visible && s.members().filter((l) => l.visible).length === 1, "solo of a hidden variant", s.members().map((l) => [l.vno, l.visible]));
// Discard on R3's entry (hidden): that variant goes, R2 stays shown
const it3 = [...ed.historyList.querySelectorAll(".ipc-hitem")].find((it) => /R3/.test(it.querySelector("b").textContent));
[...it3.querySelectorAll("button")].find((b) => b.classList.contains("ipc-del")).click();
check(!byId(s.c.id) && s.members().length === 2 && shownOf(s.id).id === s.b.id, "Discard of a hidden variant", s.members().map((l) => [l.vno, l.vshown]));
ed.renderHistory();
const gone = [...ed.historyList.querySelectorAll(".ipc-hitem")].find((it) => /R3/.test(it.querySelector("b").textContent));
check(gone && gone.classList.contains("ipc-gone"), "the discarded entry shows no Restore");
return { marks };
"""),
    # §6.4: PSD (both writers where they exist) and ORA hold the set's row once, as the variant shown
    ("layered_export_shows_the_row", HELPERS + """
await fresh();
const under = mk("Under", "grey", [0, 0, 400, 300]);
const s = mkSet([100, 80, 200, 150]);
ed.showVariant(shownOf(s.id), 2);   // green shown
shownOf(s.id).name = "The set";
const { readPsd, readOra } = await import("./editor/inpaint_layered.js");
const W = ed.width, H = ed.height;
const layered = async (fmt, bands) => {
    const keep = ed.constructor.bands;
    if (bands === false) ed.constructor.bands = false;
    try {
        let blob = null;
        const r = await ed.exportLayeredBands(fmt);
        if (r) blob = r.blob;
        else {
            const { buildLayered } = await import("./editor/inpaint_jobs.js");
            const { layers } = ed.exportLayerStack(fmt);
            blob = await buildLayered(fmt, { width: W, height: H, layers, composite: ed.flattenToCanvas({ forRun: true }) });
        }
        return { bytes: new Uint8Array(await blob.arrayBuffer()), banded: !!r };
    } finally { ed.constructor.bands = keep; }
};
const out = {};
for (const bands of [true, false]) {
    const { bytes, banded } = await layered("psd", bands);
    const back = await readPsd(bytes);
    const names = back.layers.map((l) => l.name);
    const tag = "PSD (" + (banded ? "band writer" : "canvas writers") + ")";
    check(names.join("|") === "Background|Under|The set", tag + ": the layers", names);
    const L = back.layers.find((l) => l.name === "The set");
    const px = L && L.rgba ? [L.rgba[((L.h >> 1) * L.w + (L.w >> 1)) * 4], L.rgba[((L.h >> 1) * L.w + (L.w >> 1)) * 4 + 1], L.rgba[((L.h >> 1) * L.w + (L.w >> 1)) * 4 + 2]] : null;
    check(near(px, COLORS.green) && L.visible !== false, tag + ": the row is the variant shown", px);
    out[bands ? "psdBands" : "psdCanvas"] = banded;
}
const { bytes: ora } = await layered("ora", true);
const back = await readOra(ora, { inflateRaw: async (data) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()) });
const names = back.layers.map((l) => l.name);
check(names.filter((n) => n === "The set").length === 1 && names.length === 3, "ORA: the layers", names);
const L = back.layers.find((l) => l.name === "The set");
let px = null;
if (L && L.png) {
    const bmp = await createImageBitmap(new Blob([L.png], { type: "image/png" }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; const g = c.getContext("2d"); g.drawImage(bmp, 0, 0); bmp.close();
    px = [...g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data.slice(0, 3)];
}
check(near(px, COLORS.green), "ORA: the row is the variant shown", px);
return out;
"""),
    # V6's review: a discard of the active shown variant leaves the newly shown one active; a landing never throws away a
    # transform of its target not applied yet; a landing and a step in a Compare of the set keep two different sides
    ("review_discard_landing_and_compare_follow", HELPERS + """
await fresh();
const s = mkSet();
ed.activeLayerId = s.c.id;
check(ed.discardVariant(s.c), "discard refused", ed.status);
check(ed.activeLayerId === s.b.id, "the newly shown variant is not active", ed.activeLayerId);
// a transform pending on the target: the landing is a layer of its own and the transform stays
const t = mk("T", "red", [400, 300, 120, 100]);
ed.activeLayerId = t.id; ed.startPending("rotate");
check(ed.pending && ed.pending.layer === t, "no pending transform");
const n1 = mk("N1", "green", [400, 300, 120, 100]);
const r1 = ed.landAsVariant(n1, { variant: { of: t.id, box: [400, 300, 120, 100] }, x: 400, y: 300, width: 120, height: 100 });
check(r1.landedAs === "layer" && /being transformed/.test(r1.note || ""), "the landing during a transform", r1);
check(ed.pending && ed.pending.layer === t && !t.vset, "the transform was thrown away", { p: !!ed.pending, vset: t.vset });
ed.cancelPending();
// a Compare of two variants: a landing moves B to the new one, A stays
const u = mk("U1", "red", [600, 50, 100, 100]), u2 = mk("U2", "green", [600, 50, 100, 100]);
const set = ed.joinAsVariants([u, u2]);
check(ed.compareVariants(byId(u2.id)), "compareVariants refused", ed.status);
check(ed.compare.a === u.id && ed.compare.b === u2.id, "the sides", ed.compare);
const n2 = mk("U3", "blue", [600, 50, 100, 100]);
const r2 = ed.landAsVariant(n2, { variant: { set, box: [600, 50, 100, 100] }, x: 600, y: 50, width: 100, height: 100 });
check(r2.landedAs === "variant", "the landing did not join", r2);
check(ed.compare && ed.compare.a === u.id && ed.compare.b === n2.id, "B did not follow the landing", ed.compare);
ed.endCompare({ quiet: true });
// a set of two compared: a step changes the sides' places, never one variant on both
const w1 = mk("W1", "red", [50, 350, 90, 90]), w2 = mk("W2", "green", [50, 350, 90, 90]);
ed.joinAsVariants([w1, w2]);
check(ed.compareVariants(byId(w2.id)), "compareVariants refused (two)", ed.status);
ed.showVariant(byId(w2.id), { step: 1 });
check(ed.compare.a !== ed.compare.b && ed.compare.a === w2.id && ed.compare.b === w1.id, "a set of two: the sides after a step", ed.compare);
ed.endCompare({ quiet: true });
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
    const ed = doc != null ? ednow(doc) : null;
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

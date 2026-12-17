"""Variants of a result layer through the command core, as MCP clients and the assistant reach them (CLAUDE.md item 60 V5,
docs/PLAN_VARIANTS.md §7).

No ComfyUI, no provider: the sets are made from result layers painted in plain colours and joined (`joinAsVariants`), with
history entries of their own. list_layers, status, list_documents and the plugin API's layers() list rows (a set once, with
its `variants`); a hidden variant's id is refused by every command but set_variant, edit_variants and compare, with words
that name set_variant; set_variant shows by index, by step and by a hidden id, its switches in a row one undo step;
edit_variants removes (the shown one, by index, by id), keeps, splits and joins, each one undo step, and refuses a locked
row and a layer that is not a result; remove_layer takes a set with its variants; compare takes two variants or two results
(a and b, one side replaced), a layer without / with, the divider's split, and ends either.

    python tools/variants_mcp_test.py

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
const COLORS = { red: [230, 20, 20], green: [20, 200, 40], blue: [30, 40, 230], grey: [128, 128, 128] };
// a result layer of one colour at a box, with a history entry of its own (what a run leaves)
const mk = (name, color, box = [100, 80, 200, 150], { kind = "result" } = {}) => {
    const [x, y, w, h] = box;
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d"); g.fillStyle = "rgb(" + COLORS[color].join(",") + ")"; g.fillRect(0, 0, w, h);
    const l = ed.addLayer({ name, kind, px: ed.pixels.Layer.fromCanvas(c), x, y, w, h, ref: null, dirty: true });
    ed.history.push({ name, layerId: l.id, ref: { filename: "variants_mcp_" + l.id + ".png", subfolder: "inpaint_canvas", type: "input" }, x, y, w, h, seed: 100 + ed.history.length, mode: "api", prompt: "prompt of " + name });
    return l;
};
// a set of three on one box: red (1), green (2), blue (3, shown)
const mkSet = (box, names = ["R1", "R2", "R3"]) => {
    const a = mk(names[0], "red", box), b = mk(names[1], "green", box), c = mk(names[2], "blue", box);
    const id = ed.joinAsVariants([a, b, c]);
    if (typeof id !== "string") throw new Error("join: " + ed.status);
    return { id, a, b, c, members: () => ed.layers.filter((l) => l.vset === id) };
};
const shownOf = (set) => ed.layers.find((l) => l.vset === set && l.vshown) || null;
const fresh = async () => {
    try { ed.endCompare({ quiet: true }); } catch (_) { /* none */ }
    for (const l of [...ed.layers]) if (l.locked) l.locked = false;
    ed.layers = []; ed.groups = []; ed.history = []; ed.activeLayerId = null; ed.layerSel = new Set(); ed._solo = null;
    ed.undoHistory.clear();
    ed.renderLayers(); ed.renderHistory();
};
const check = (ok, what, got) => { if (!ok) throw new Error(what + (got === undefined ? "" : ": " + JSON.stringify(got))); };
const refused = async (name, args, want) => {
    let msg = null;
    try { await run(name, { doc, ...args }); } catch (err) { msg = String(err.message || err); }
    check(msg && (want instanceof RegExp ? want.test(msg) : msg.includes(want)), name + " was not refused as expected", msg);
    return msg;
};
"""

STEPS = [
    ("setup", """
const d = await run("new_document");
window.__vm = d.id;
const e = ednow(d.id);
host.shell.activate(e);
await run("new_canvas", { doc: d.id, width: 800, height: 500 });
return { doc: d.id, tiles: !!e.tileMode };
"""),
    # §7 row 1: rows only, a set's entry with its variants; status counts result rows; the plugin API lists rows
    ("rows_in_list_layers_status_and_plugins", HELPERS + """
await fresh();
const s = mkSet([100, 80, 200, 150]);
const p = mk("Plain", "grey", [400, 200, 120, 100]);
const ll = await run("list_layers", { doc });
check(ll.layers.map((l) => l.id).join() === [s.c.id, p.id].join(), "list_layers lists rows only", ll.layers.map((l) => l.name));
const row = ll.layers[0];
check(row.variants && row.variants.set === s.id && row.variants.shown === 3 && row.variants.count === 3, "the row's variants", row.variants);
check(row.variants.items.map((i) => [i.id, i.index, i.shown]).join("|") === [[s.a.id, 1, false], [s.b.id, 2, false], [s.c.id, 3, true]].join("|"), "the items", row.variants.items);
check(row.variants.items[0].prompt === "prompt of R1" && row.variants.items[0].seed != null, "an item's prompt and seed", row.variants.items[0]);
check(!ll.layers[1].variants, "a plain layer has no variants", ll.layers[1]);
const st = await run("status", { doc });
check(st.layers.length === 2 && st.results === 2, "status: rows and result rows", { layers: st.layers.length, results: st.results });
const docs = await run("list_documents");
check(docs.documents.find((x) => x.id === doc).layers === 2, "list_documents counts rows", docs.documents.find((x) => x.id === doc));
const { Document } = await import("./plugins.js");
const pd = new Document(ed);
check(pd.layers().map((l) => l.id).join() === [s.c.id, p.id].join(), "the plugin API's layers()", pd.layers().map((l) => l.name));
check(pd.layer(s.a.id).variant_hidden === true && pd.rawLayer(s.a.id) === s.a, "the plugin API reaches a hidden variant by id");
return { rows: ll.layers.map((l) => l.name), results: st.results };
"""),
    # §7 row 2: a hidden variant's id refused with words that name set_variant; names over rows only
    ("hidden_variant_refused_by_name_and_id", HELPERS + """
await fresh();
const s = mkSet([100, 80, 200, 150]);
const want = "layer " + s.a.id + " is variant 1 of 3 of R3 and not shown: set_variant shows it";
await refused("set_layer", { layer: s.a.id, opacity: 0.5 }, want);
await refused("remove_layer", { layer: s.a.id }, want);
await refused("set_active_layer", { layer: s.b.id }, "is variant 2 of 3 of R3");
check(s.a.opacity == null || s.a.opacity === 1, "the hidden variant was changed");
// a hidden member's name is no row's: not found; a part of a name finds the row
await refused("set_layer", { layer: "R1", opacity: 0.5 }, 'no layer "R1"');
const got = await run("set_layer", { doc, layer: "R3", opacity: 0.9 });
check(got.id === s.c.id, "the row by name", got);
return "ok";
"""),
    # §7 set_variant: index, step, a hidden id alone; one undo step for switches in a row
    ("set_variant_index_step_and_id", HELPERS + """
await fresh();
const s = mkSet([100, 80, 200, 150]);
const u0 = ed.undo.length;
const r1 = await run("set_variant", { doc, layer: s.c.id, index: 1 });
check(r1.id === s.a.id && r1.variant.index === 1 && r1.variant.count === 3 && shownOf(s.id).id === s.a.id, "index 1", r1);
const r2 = await run("set_variant", { doc, layer: "R3", step: 1 });
check(r2.id === s.b.id && shownOf(s.id).id === s.b.id, "step +1 from 1 (the row found by its set's name? no: by the shown one's)", r2);
const r3 = await run("set_variant", { doc, layer: s.c.id });
check(r3.id === s.c.id && shownOf(s.id).id === s.c.id, "a hidden id alone shows it", r3);
const r4 = await run("set_variant", { doc, layer: s.c.id, step: -1 });
check(r4.id === s.b.id, "step -1", r4);
check(ed.undo.length === u0 + 1, "switches in a row are one undo step", ed.undo.length - u0);
await run("undo", { doc });
check(shownOf(s.id).id === s.c.id, "the undo shows variant 3 again", shownOf(s.id) && shownOf(s.id).vno);
await refused("set_variant", { layer: s.c.id }, "give index (1 to 3) or step");
await refused("set_variant", { layer: s.c.id, index: 7 }, "has no variant 7");
const p = mk("Plain", "grey", [400, 200, 120, 100]);
await refused("set_variant", { layer: p.id, index: 1 }, "has no variants");
byId(s.c.id).locked = true;
await refused("set_variant", { layer: s.c.id, index: 1 }, "is locked");
byId(s.c.id).locked = false;
return { shown: shownOf(s.id).vno };
"""),
    # §7 edit_variants: remove (shown, index, id), keep, split, join; one undo step each; refusals
    ("edit_variants_remove_keep_split_join", HELPERS + """
await fresh();
let s = mkSet([100, 80, 200, 150]);
let u = ed.undo.length;
const a1 = await run("edit_variants", { doc, layer: s.c.id, action: "remove", index: 2 });
check(!byId(s.b.id) && s.members().length === 2 && a1.variant && a1.variant.count === 2 && a1.layer.id === s.c.id, "remove index 2", a1);
check(ed.undo.length === u + 1, "one undo step", ed.undo.length - u);
await run("undo", { doc });
check(byId(s.b.id) && s.members().length === 3, "the undo brings variant 2 back");
const a2 = await run("edit_variants", { doc, layer: s.a.id, action: "remove" });
check(!byId(s.a.id) && shownOf(s.id).id === s.c.id, "remove by a hidden id takes that one, the shown one stays", a2);
const a3 = await run("edit_variants", { doc, layer: s.c.id, action: "remove" });
check(!byId(s.c.id) && byId(s.b.id) && !byId(s.b.id).vset && a3.layer.id === s.b.id && a3.variant === null, "removing the shown one of two leaves a plain layer", a3);
await fresh();
s = mkSet([100, 80, 200, 150]);
await refused("edit_variants", { layer: s.c.id, action: "keep", index: 1 }, "works on the shown variant");
await refused("edit_variants", { layer: s.a.id, action: "keep" }, "works on the shown variant");
u = ed.undo.length;
const k = await run("edit_variants", { doc, layer: s.c.id, action: "keep" });
check(!byId(s.a.id) && !byId(s.b.id) && byId(s.c.id) && !byId(s.c.id).vset && k.variant === null && ed.undo.length === u + 1, "keep", k);
await fresh();
s = mkSet([100, 80, 200, 150]);
const sp = await run("edit_variants", { doc, layer: s.c.id, action: "split" });
check([s.a, s.b, s.c].every((l) => byId(l.id) && !l.vset) && sp.layers === 3 && !s.a.visible && s.c.visible, "split", sp);
const j = await run("edit_variants", { doc, action: "join", layers: [s.a.id, s.b.id, s.c.id] });
check(j.variant && j.variant.count === 3 && j.layers === 1 && j.layer.id === s.c.id, "join", j);
await refused("edit_variants", { layer: s.c.id, action: "flip" }, "action is remove, keep, split or join");
await refused("edit_variants", { action: "join", layers: [s.c.id] }, "join needs two or more result layers");
const paint = ed.addLayer({ name: "Paint", kind: "paint", px: ed.pixels.Layer.fromCanvas(Object.assign(document.createElement("canvas"), { width: 10, height: 10 })), x: 0, y: 0, w: 10, h: 10, ref: null, dirty: true });
const q = mk("Q", "grey", [400, 200, 120, 100]);
await refused("edit_variants", { action: "join", layers: [q.id, paint.id] }, "is not a result layer");
byId(s.c.id).locked = true;
await refused("edit_variants", { layer: s.c.id, action: "split" }, "is locked");
byId(s.c.id).locked = false;
return { joined: j.variant };
"""),
    # §7 remove_layer: a set's row goes with all its variants
    ("remove_layer_takes_the_set", HELPERS + """
await fresh();
const s = mkSet([100, 80, 200, 150]);
const p = mk("Plain", "grey", [400, 200, 120, 100]);
const r = await run("remove_layer", { doc, layer: "R3" });
check(r.removed === s.c.id && r.variants_removed === 2 && r.layers === 1 && !s.members().length && byId(p.id), "remove_layer of a set", r);
const r2 = await run("remove_layer", { doc, layer: p.id });
check(r2.variants_removed === 0 && r2.layers === 0, "remove_layer of a plain layer", r2);
return r;
"""),
    # §7 compare: two variants (a hidden id), one side replaced, the layer mode, the split, the end; refusals
    ("compare_both_modes", HELPERS + """
await fresh();
const s = mkSet([100, 80, 200, 150]);
const other = mk("Other", "grey", [400, 200, 120, 100]);
const c1 = await run("compare", { doc, a: s.a.id, b: s.c.id });
check(c1.compare && c1.mode === "results" && c1.a === s.a.id && c1.b === s.c.id && c1.labels[0] === "A · R3, variant 1" && c1.labels[1] === "B · R3, variant 3", "two variants", c1);
check(ed.compareSide("a").local === s.id, "a pair of one set compares locally");
const c2 = await run("compare", { doc, b: s.b.id, split: 0.3 });
check(c2.a === s.a.id && c2.b === s.b.id && c2.split === 0.3, "b replaced, a kept, the split", c2);
const c3 = await run("compare", { doc, layer: other.id });
check(c3.mode === "layer" && c3.layer === other.id && c3.a === null && c3.split === 0.3 && c3.labels[0] === "Without · Other", "without / with", c3);
const c4 = await run("compare", { doc, layer: s.a.id });
check(c4.mode === "layer" && c4.layer === s.c.id, "a set's hidden variant compares its row's shown one", c4);
await refused("compare", { b: s.b.id }, "give both a and b");
await refused("compare", { a: s.a.id, b: s.a.id }, "the same layer");
const paint = ed.addLayer({ name: "Paint", kind: "paint", px: ed.pixels.Layer.fromCanvas(Object.assign(document.createElement("canvas"), { width: 10, height: 10 })), x: 0, y: 0, w: 10, h: 10, ref: null, dirty: true });
await refused("compare", { a: paint.id, b: other.id }, "is not a result layer");
await refused("compare", { layer: other.id, a: s.a.id }, "not both");
const off = await run("compare", { doc, enabled: false });
check(!off.compare && off.mode === null && !ed.compare, "enabled false ends it", off);
// with none of them: enabled true on a set's row compares the variant before the shown one with the shown one
ed.activeLayerId = s.c.id;
const on = await run("compare", { doc, enabled: true });
check(on.compare && on.mode === "results" && on.a === s.b.id && on.b === s.c.id, "enabled true on a set's row", on);
const tog = await run("compare", { doc });
check(!tog.compare, "left out toggles it off", tog);
return { c1: c1.labels, c3: c3.labels };
"""),
]

CLEANUP = """
try { await run("close_document", { doc: window.__vm, force: true }); } catch (_) { /* gone */ }
return "ok";
"""

PRE = """(async () => {
    const commands = window.__cmds.commands, host = window.__host;
    const run = (n, a) => commands.run(n, a || {});
    const ednow = (id) => host.editors().find((e) => e.node.id === id);
    const doc = window.__vm;
    const ed = doc != null ? ednow(doc) : null;
    %s
})()"""


async def run_all(c):
    await c.eval("(async () => { window.__cmds = await import('./commands.js'); window.__host = (await import('./editor/host.js')).host; window.__vm = null; await import('./shell.js'); return 1; })()")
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

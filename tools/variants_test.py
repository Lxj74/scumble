"""Variants of a result layer, landing as a variant (CLAUDE.md item 60 V2, docs/PLAN_VARIANTS.md §5), against the loopback
provider (it answers an edit with the crop it was sent) and a stubbed local queue (as tools/areas_test.py's).

No ComfyUI, no API key. A second Generate on the same selection joins the first result as variant 2, made from the picture
under it (variant 1 painted red: no red in variant 2's crop, nor pulled in by the colour match); Shift (as "layer") and
another box make new layers; a target locked during the run makes a new layer and says why; as "variant" without a result
layer is refused before anything is sent; the setting "a new layer" turns it off; four queued local runs land as one set of
four, and a later local run sends the picture without the set; Each area twice gives each area's layer two variants.
Session C, the count: an API count of 3 is one set of three with three seeds sent; a local count of 3 (the field beside
Generate) queues three prompts with three seeds that land as one set; Cancel after the first leaves one plain layer and
sends no more.

    python tools/variants_test.py

Start the app first: ./node_modules/.bin/electron . --remote-debugging-port=9555 --no-comfy
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdp import session  # noqa: E402

LOOP = """{ id: "loopback_variants", kind: "provider", provider: "loopback", providerLabel: "Loopback", model: "loopback", input: "edit", name: "Loopback variants", settings: [], limits: { min: 64, max: 512, step: 16, pixels: 0, minPixels: 0, ratio: 0, aspects: [] } }"""
LOOP_SLOW = """{ id: "loopback_variants_slow", kind: "provider", provider: "loopback", providerLabel: "Loopback", model: "loopback", input: "edit", name: "Loopback variants (slow)", settings: [], fixed: { delay_ms: 1500 }, limits: { min: 64, max: 512, step: 16, pixels: 0, minPixels: 0, ratio: 0, aspects: [] } }"""

HELPERS = """
const RECT = { doc, x: 400, y: 300, w: 200, h: 150 };
const sel = () => run("select_rect", RECT);
const byId = (id) => ed.layers.find((l) => l.id === id);
const lastLayer = () => byId(ed.history[ed.history.length - 1].layerId);
// red pixels of a layer (opaque, r high, g and b low) and the largest |r - g| of its opaque pixels (a tint)
const redOf = (l) => {
    const d = l.px.readRect(0, 0, l.px.width, l.px.height).data;
    let red = 0, tint = 0;
    for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        if (d[i] > 200 && d[i + 1] < 80 && d[i + 2] < 80) red++;
        tint = Math.max(tint, Math.abs(d[i] - d[i + 1]));
    }
    return { red, tint };
};
const members = (set) => ed.layers.filter((l) => l.vset === set);
"""

LOCAL = """
const klein = host.shell.recipes().find((r) => r.id === "flux3_klein_local");
if (!klein) throw new Error("flux3_klein_local is not listed");
const saved = { connected: host.connected, objectInfo: host.objectInfo, ensure: host.ensureOnServer, missing: host.missingFilesRefusal, recipe: host.recipe, fetch: window.fetch, server: host.server, socket: host._socketWas };
const posts = [];
window.__varIds = window.__varIds || 0;
const hapi = (await import('./editor/host.js')).api;
// a result per prompt (the editor takes a result it has seen once only), landed at the box the run was queued for
const resultFor = async (i) => {
    const png = await new Promise((r) => { const c = document.createElement("canvas"); c.width = 64; c.height = 64; const x = c.getContext("2d"); x.fillStyle = "rgb(" + (10 + i * 20) + ",40,90)"; x.fillRect(0, 0, 64, 64); c.toBlob(r, "image/png"); });
    return host.uploadResult(png, "variants_local_" + Date.now() + "_" + i + ".png");
};
const landPrompt = async (p, i) => {
    const ref = await resultFor(i);
    const [x, y, width, height] = p.box;
    hapi.dispatch("executed", { prompt_id: p.id, output: { inpaint_result: [{ ...ref, x, y, width, height, canvas_node: ed.node.id }] } });
    await wait(150);
    hapi.dispatch("execution_success", { prompt_id: p.id });
};
const install = () => {
    host.connected = true;
    host.server = { ...(host.server || {}), state: "connected" };
    host._socketWas = true;
    host.objectInfo = Object.fromEntries(klein.needs.map((n) => [n, { input: { required: {} } }]));
    host.missingFilesRefusal = () => null;
    host.ensureOnServer = async () => null;
    window.fetch = async (url, init) => {
        if (/\\/prompt$/.test(String(url)) && init && init.method === "POST") {
            const id = "variants-" + Date.now() + "-" + (++window.__varIds);
            posts.push({ body: JSON.parse(init.body), id, box: host.variantBox(ed) });
            return new Response(JSON.stringify({ prompt_id: id, number: posts.length, node_errors: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (/\\/queue$/.test(String(url)) && !(init && init.method === "POST")) {
            const open = [...(ed._localRuns || [])].map(String);
            return new Response(JSON.stringify({ queue_running: [], queue_pending: open.map((x, k) => [k + 1, x, {}, {}, []]) }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return saved.fetch.call(window, url, init);
    };
    host.setRecipe(klein);
};
const uninstall = () => {
    host.connected = saved.connected; host.server = saved.server; host._socketWas = saved.socket; host.objectInfo = saved.objectInfo; host.ensureOnServer = saved.ensure; host.missingFilesRefusal = saved.missing; window.fetch = saved.fetch;
    host.setRecipe(saved.recipe);
    if (ed._localRuns) ed._localRuns.clear();
    if (ed.runProgress) for (const p of posts) ed.runProgress.done(p.id);
};
const stateOf = (p) => JSON.parse(p.body.prompt[klein.canvas].inputs.canvas_state);
"""

STEPS = [
    ("setup", """
const d = await run("new_document");
window.__v = d.id;
const e = ednow(d.id);
host.shell.activate(e);
await run("new_canvas", { doc: d.id, width: 1600, height: 1000 });
e.cropSettings.fill = "none";
e.cropSettings.colorMatch = true;
e.cropSettings.context = "auto";
window.__prevRecipe = host.recipe;
host.setRecipe(%s);
if (!e._variantsSelect) throw new Error("no Same area again control");
return { doc: d.id, tiles: !!e.tileMode, setting: e._variantsSelect.value };
""" % LOOP),
    # the second run on the same selection: variant 2, made from the picture under variant 1 (painted red)
    ("second_run_joins_without_the_first", HELPERS + """
await sel();
const g1 = await run("generate", { doc, timeout: 60 });
if (g1.landed_as !== "layer" || g1.variant !== null) throw new Error("first run: " + JSON.stringify({ a: g1.landed_as, v: g1.variant }));
const first = lastLayer();
await run("select_none", { doc });
await run("draw_shape", { doc, kind: "rectangle", x: first.x, y: first.y, w: first.w, h: first.h, fill_color: "#ff0000", layer: first.id });
if (redOf(first).red < 1000) throw new Error("the first result was not painted red: " + JSON.stringify(redOf(first)));
await sel();
ed.activeLayerId = null;   // the rule finds the row by its box, not by the active layer
const g2 = await run("generate", { doc, timeout: 60 });
const second = lastLayer();
if (g2.landed_as !== "variant" || !g2.variant || g2.variant.index !== 2 || g2.variant.count !== 2) throw new Error("second run: " + JSON.stringify({ a: g2.landed_as, v: g2.variant, notes: g2.notes, status: g2.status }));
if (second.vset !== first.vset || !second.vshown || first.vshown || first.visible || !second.visible) throw new Error("the set: " + JSON.stringify([first, second].map((l) => ({ vset: l.vset, vno: l.vno, vshown: l.vshown, visible: l.visible }))));
if (second.name !== first.name) throw new Error("the row's name: " + second.name + " / " + first.name);
if (ed.layers.indexOf(second) !== ed.layers.indexOf(first) + 1) throw new Error("the new variant is not directly above the one before");
const r2 = redOf(second);
if (r2.red !== 0 || r2.tint > 12) throw new Error("variant 2 holds variant 1's red: " + JSON.stringify(r2));
if (!/variant 2 of 2 of/.test(ed.status)) throw new Error("status: " + ed.status);
window.__set = first.vset;
// one undo takes the landing back: variant 1 shown again, a plain layer
await run("undo", { doc });
if (byId(second.id) || !byId(first.id) || !byId(first.id).visible || byId(first.id).vset) throw new Error("undo: " + JSON.stringify(ed.layers.map((l) => ({ id: l.id, vset: l.vset, visible: l.visible }))));
await run("redo", { doc });
if (!byId(second.id) || members(first.vset).length !== 2) throw new Error("redo");
// the crop alone (no colour match to wash a red crop white): variant 1, red, shown again, then a third run
ed.showVariant(byId(first.id), 1);
if (!byId(first.id).vshown) throw new Error("variant 1 not shown");
ed.cropSettings.colorMatch = false;
let r3;
try {
    const g3 = await run("generate", { doc, timeout: 60 });
    if (g3.landed_as !== "variant" || g3.variant.index !== 3 || g3.variant.count !== 3) throw new Error("third run: " + JSON.stringify(g3.variant));
    r3 = redOf(lastLayer());
    if (r3.red !== 0) throw new Error("variant 3's crop holds variant 1's red: " + JSON.stringify(r3));
} finally { ed.cropSettings.colorMatch = true; }
return { first: first.id, second: second.id, red: r2, red3: r3, status: ed.status };
"""),
    # Shift (as layer), another box: new layers; the setting "a new layer": a new layer
    ("layer_other_box_and_setting", HELPERS + """
await sel();
const n0 = members(window.__set).length;
const g = await run("generate", { doc, as: "layer", timeout: 60 });
if (g.landed_as !== "layer" || lastLayer().vset) throw new Error("as layer: " + g.landed_as);
await run("remove_layer", { doc, layer: lastLayer().id });
await run("select_rect", { doc, x: 1100, y: 600, w: 180, h: 160 });
const g2 = await run("generate", { doc, timeout: 60 });
if (g2.landed_as !== "layer" || lastLayer().vset) throw new Error("another box: " + g2.landed_as);
await sel();
ed._variantsSelect.value = "off"; ed._variantsSelect.dispatchEvent(new Event("change"));
if (ed.genSettings.variants !== "off") throw new Error("the setting");
const g3 = await run("generate", { doc, timeout: 60 });
if (g3.landed_as !== "layer" || lastLayer().vset) throw new Error("setting off: " + g3.landed_as);
await run("remove_layer", { doc, layer: lastLayer().id });
ed._variantsSelect.value = "auto"; ed._variantsSelect.dispatchEvent(new Event("change"));
if (members(window.__set).length !== n0) throw new Error("the set changed: " + members(window.__set).length);
return { as_layer: g.landed_as, other_box: g2.landed_as, off: g3.landed_as };
"""),
    # as "variant" without a result layer: refused, nothing sent
    ("as_variant_refused_without_a_result_layer", HELPERS + """
await run("select_rect", { doc, x: 900, y: 100, w: 120, h: 120 });
ed.activeLayerId = null;
const h0 = ed.history.length;
let msg = "";
try { await run("generate", { doc, as: "variant", timeout: 30 }); } catch (e) { msg = String(e.message || e); }
if (!/Select a result layer to add a variant to/.test(msg)) throw new Error("refusal: " + msg);
if (ed.history.length !== h0 || ed.providerPending) throw new Error("something ran");
return { msg };
"""),
    # the target locked during the run: a new layer, and the status line says why
    ("locked_during_the_run", HELPERS + """
host.setRecipe(%s);
try {
    await sel();
    const row = ed.layers.find((l) => l.vset === window.__set && l.vshown);
    const n0 = members(window.__set).length;
    const p = ed.generate();
    await wait(400);
    await run("set_layer", { doc, layer: row.id, locked: true });
    await p;
    for (let i = 0; i < 100 && ed.providerPending; i++) await wait(100);
    const l = lastLayer();
    if (l.vset || members(window.__set).length !== n0) throw new Error("joined a locked layer");
    if (!ed.lastLanding || ed.lastLanding.landedAs !== "layer" || !/locked during the run/.test(ed.lastLanding.note || "") || !/locked during the run/.test(ed.status)) throw new Error("the word: " + JSON.stringify(ed.lastLanding) + " / " + ed.status);
    await run("set_layer", { doc, layer: row.id, locked: false });
    await run("remove_layer", { doc, layer: l.id });
    return { note: ed.lastLanding.note };
} finally { host.setRecipe(%s); }
""" % (LOOP_SLOW, LOOP)),
    # four queued local runs on one box: one set of four; a later run sends the picture without the set
    ("four_local_runs_one_set", HELPERS + LOCAL + """
install();
try {
    await run("select_rect", { doc, x: 200, y: 600, w: 160, h: 140 });
    ed.activeLayerId = null;
    const h0 = ed.history.length;
    for (let k = 0; k < 4; k++) { const out = await ed.generate(); if (out && out.error) throw out.error; }
    if (posts.length !== 4) throw new Error("posted " + posts.length);
    const base0 = stateOf(posts[0]).base.filename;
    for (let k = 0; k < 4; k++) await landPrompt(posts[k], k);
    for (let i = 0; i < 100 && ed.history.length < h0 + 4; i++) await wait(50);
    const landed = ed.history.slice(h0).map((h) => byId(h.layerId));
    const sets = new Set(landed.map((l) => l && l.vset));
    if (landed.length !== 4 || sets.size !== 1 || !landed[0].vset) throw new Error("not one set: " + JSON.stringify(landed.map((l) => l && { vset: l.vset, vno: l.vno, vshown: l.vshown })));
    const set = landed[0].vset;
    const ms = members(set);
    if (ms.length !== 4 || ms.filter((l) => l.vshown).length !== 1 || !landed[3].vshown) throw new Error("members: " + JSON.stringify(ms.map((l) => ({ vno: l.vno, vshown: l.vshown }))));
    if (ed._variantReserved && ed._variantReserved.size) throw new Error("a reservation left: " + ed._variantReserved.size);
    // a fifth run: a variant, its picture the one without the set (the same bytes, so the same hashed name as the first's)
    await ed.generate();
    const st5 = stateOf(posts[4]);
    if (st5.base.filename !== base0) throw new Error("the fifth run sent the set: " + st5.base.filename + " / " + base0);
    // as a layer: the picture with the set's shown variant
    await ed.generate({ as: "layer" });
    const st6 = stateOf(posts[5]);
    if (st6.base.filename === base0) throw new Error("a run as a layer sent the picture without the set");
    await landPrompt(posts[4], 4);
    await landPrompt(posts[5], 5);
    for (let i = 0; i < 100 && ed.history.length < h0 + 6; i++) await wait(50);
    if (members(set).length !== 5) throw new Error("the fifth did not join: " + members(set).length);
    if (lastLayer().vset) throw new Error("the sixth joined");
    return { set, count: members(set).length, base: base0, sixth: st6.base.filename };
} finally { uninstall(); }
"""),
    # a local run that fails lets go of its reservation
    ("failed_local_run_lets_go", HELPERS + LOCAL + """
install();
try {
    await run("select_rect", { doc, x: 1250, y: 150, w: 120, h: 120 });
    ed.activeLayerId = null;
    await ed.generate();
    if (!ed._variantReserved || ed._variantReserved.size !== 1) throw new Error("no reservation");
    hapi.dispatch("execution_error", { prompt_id: posts[0].id, node_id: "1", node_type: "x", exception_message: "test failure" });
    await wait(100);
    if (ed._variantReserved.size !== 0) throw new Error("the reservation stayed");
    return "ok";
} finally { uninstall(); }
"""),
    # the first landing of a box's queued runs deleted before the second lands (or recorded long ago by a run whose prompt
    # never ended): the second is the box's first again, a plain layer with no word, and the third joins it (V5's fix of the
    # commands gate's refs_over_cap: "the layer it was to be a variant of is gone" for a layer nobody asked about)
    ("first_landing_deleted_the_rest_start_again", HELPERS + LOCAL + """
install();
try {
    await run("select_rect", { doc, x: 1250, y: 600, w: 120, h: 120 });
    ed.activeLayerId = null;
    const h0 = ed.history.length;
    for (let k = 0; k < 3; k++) await ed.generate();
    if (posts.length !== 3) throw new Error("posted " + posts.length);
    await landPrompt(posts[0], 0);
    for (let i = 0; i < 100 && ed.history.length < h0 + 1; i++) await wait(50);
    const first = lastLayer();
    await run("remove_layer", { doc, layer: first.id });
    await landPrompt(posts[1], 1);
    for (let i = 0; i < 100 && ed.history.length < h0 + 2; i++) await wait(50);
    const second = lastLayer();
    if (!second || second === first || second.vset) throw new Error("the second is not a plain layer: " + JSON.stringify(second && { vset: second.vset }));
    if (/is a new layer/.test(ed.status) || (ed.lastLanding && ed.lastLanding.note)) throw new Error("a word for a layer nobody asked about: " + ed.status);
    await landPrompt(posts[2], 2);
    for (let i = 0; i < 100 && ed.history.length < h0 + 3; i++) await wait(50);
    const third = lastLayer();
    if (!third.vset || third.vset !== second.vset || members(third.vset).length !== 2) throw new Error("the third did not join the second: " + JSON.stringify({ third: third.vset, second: second.vset }));
    if (ed._variantReserved && ed._variantReserved.size) throw new Error("a reservation left: " + ed._variantReserved.size);
    return { set: third.vset, status: ed.status.slice(0, 120) };
} finally { uninstall(); }
"""),
    # Each area twice: each area's layer two variants
    ("each_area_twice", HELPERS + """
await run("select_rect", { doc, x: 100, y: 100, w: 150, h: 150 });
await run("select_rect", { doc, x: 1300, y: 120, w: 160, h: 140, mode: "add" });
await run("select_rect", { doc, x: 700, y: 780, w: 180, h: 150, mode: "add" });
const g1 = await run("generate", { doc, each_area: true, timeout: 120 });
const ids1 = ed.history.slice(-3).map((h) => h.layerId);
const g2 = await run("generate", { doc, each_area: true, timeout: 120 });
const ids2 = ed.history.slice(-3).map((h) => h.layerId);
if (g1.generated !== 3 || g2.generated !== 3) throw new Error("ran " + g1.generated + " / " + g2.generated);
const pairs = ids1.map((id, k) => [byId(id), byId(ids2[k])]);
for (const [a, b] of pairs) {
    if (!a || !b || !a.vset || a.vset !== b.vset || members(a.vset).length !== 2 || !b.vshown) throw new Error("an area's pair: " + JSON.stringify([a, b].map((l) => l && { vset: l.vset, vno: l.vno, vshown: l.vshown, box: [l.x, l.y, l.w, l.h] })));
}
if (new Set(pairs.map(([a]) => a.vset)).size !== 3) throw new Error("the areas share a set");
// V5: the answer's layers say where each area's run landed (the first plain, the second a variant 2 of 2)
if (g1.layers.some((l) => l.landed_as !== "layer" || l.variant !== null && l.variant.index !== 1)) throw new Error("each_area's first answer: " + JSON.stringify(g1.layers.map((l) => [l.landed_as, l.variant])));
if (g2.layers.length !== 3 || g2.layers.some((l, k) => l.landed_as !== "variant" || !l.variant || l.variant.set !== pairs[k][0].vset || l.variant.index !== 2 || l.variant.count !== 2 || !l.variants || l.variants.count !== 2)) throw new Error("each_area's second answer: " + JSON.stringify(g2.layers.map((l) => [l.landed_as, l.variant])));
return { sets: pairs.map(([a]) => a.vset), second: g2.layers.map((l) => l.landed_as) };
"""),
    # session C, the count: an API count of 3 is one set of three with three seeds sent (the seed field's, + 1, + 2 with
    # random off; three random ones with it on), the status line counting the runs; as "layer" a count of 2 is two layers
    ("api_count_of_three_one_set", HELPERS + """
await run("select_rect", { doc, x: 1000, y: 380, w: 220, h: 160 });
ed.activeLayerId = null;
const calls = [], seen = [];
const orig = host.runProvider, ss = ed.setStatus;
host.runProvider = function (e, o) { calls.push({ seed: e.genSettings.seed, k: o && o.countRun ? o.countRun.k : null }); return orig.call(this, e, o); };
ed.setStatus = (t, o) => { seen.push(String(t)); return ss.call(ed, t, o); };
ed.genSettings.seedRandom = false; ed.genSettings.seed = 1000;
try {
    const g = await run("generate", { doc, count: 3, timeout: 120 });
    if (calls.length !== 3 || calls.map((c) => c.k).join() !== "1,2,3") throw new Error("runs: " + JSON.stringify(calls));
    if (!g.variants || g.variants.map((v) => v.seed).join() !== "1000,1001,1002") throw new Error("seeds sent: " + JSON.stringify(g.variants));
    const ls = g.variants.map((v) => byId(v.id));
    if (ls.length !== 3 || !ls[0] || !ls[0].vset || new Set(ls.map((l) => l && l.vset)).size !== 1) throw new Error("not one set: " + JSON.stringify(ls.map((l) => l && { vset: l.vset, vno: l.vno })));
    if (members(ls[0].vset).length !== 3 || !ls[2].vshown || ls[0].visible || ls[1].visible) throw new Error("members: " + JSON.stringify(members(ls[0].vset).map((l) => ({ vno: l.vno, vshown: l.vshown, visible: l.visible }))));
    if (g.variants.map((v) => v.index).join() !== "1,2,3") throw new Error("indexes: " + JSON.stringify(g.variants));
    if (g.count.asked !== 3 || g.count.sent !== 3 || g.count.landed !== 3 || g.count.stopped !== null) throw new Error("count: " + JSON.stringify(g.count));
    if (g.landed_as !== "variant" || !g.variant || g.variant.count !== 3) throw new Error("answer: " + JSON.stringify({ a: g.landed_as, v: g.variant }));
    if (!seen.some((t) => /^Run 2 of 3: Sending crop/.test(t)) || !seen.some((t) => /^Run 3 of 3: Sending crop/.test(t))) throw new Error("status: " + JSON.stringify(seen.filter((t) => /Sending/.test(t))));
    if (ed._variantReserved && ed._variantReserved.size) throw new Error("a reservation left");
    // random on, as a layer: two plain layers, two different seeds
    ed.genSettings.seedRandom = true;
    calls.length = 0;
    const g2 = await run("generate", { doc, count: 2, as: "layer", timeout: 120 });
    if (g2.variants.length !== 2 || g2.variants.some((v) => !byId(v.id) || byId(v.id).vset || v.index !== null)) throw new Error("as layer: " + JSON.stringify(g2.variants));
    if (calls.length !== 2 || calls[0].seed === calls[1].seed) throw new Error("random seeds: " + JSON.stringify(calls));
    if (members(ls[0].vset).length !== 3) throw new Error("as layer joined the set");
    for (const v of g2.variants) await run("remove_layer", { doc, layer: v.id });
    return { seeds: g.variants.map((v) => v.seed), set: ls[0].vset, random: calls.map((c) => c.seed) };
} finally { host.runProvider = orig; ed.setStatus = ss; ed.genSettings.seedRandom = true; }
"""),
    # a local count of 3 (the field beside Generate, a plain click): three prompts at once, three seeds, one set of three
    ("local_count_of_three_one_set", HELPERS + LOCAL + """
install();
try {
    if (!ed._countInput || ed._countField.hidden) throw new Error("no Count field beside Generate");
    await run("select_rect", { doc, x: 600, y: 560, w: 160, h: 140 });
    ed.activeLayerId = null;
    const h0 = ed.history.length;
    ed._countInput.value = "3"; ed._countInput.dispatchEvent(new Event("change"));
    if (ed.genSettings.count !== 3) throw new Error("the field: " + ed.genSettings.count);
    const out = await ed.generate();
    if (out && out.error) throw out.error;
    if (posts.length !== 3) throw new Error("posted " + posts.length);
    const seeds = posts.map((p) => stateOf(p).gen.seed);
    if (new Set(seeds).size !== 3) throw new Error("seeds: " + JSON.stringify(seeds));
    if (!ed.lastCount || ed.lastCount.sent !== 3 || !/Queued 3 runs on the same area/.test(ed.status)) throw new Error("count: " + JSON.stringify(ed.lastCount) + " / " + ed.status);
    for (let k = 0; k < 3; k++) await landPrompt(posts[k], k);
    for (let i = 0; i < 100 && ed.history.length < h0 + 3; i++) await wait(50);
    const landed = ed.history.slice(h0).map((h) => byId(h.layerId));
    if (landed.length !== 3 || !landed[0] || !landed[0].vset || new Set(landed.map((l) => l && l.vset)).size !== 1) throw new Error("not one set: " + JSON.stringify(landed.map((l) => l && { vset: l.vset, vno: l.vno })));
    if (members(landed[0].vset).length !== 3 || members(landed[0].vset).filter((l) => l.vshown).length !== 1) throw new Error("members");
    if (ed._variantReserved && ed._variantReserved.size) throw new Error("a reservation left: " + ed._variantReserved.size);
    // an upscaler takes no count: the field hides
    const up = host.shell.recipes().find((r) => r.task === "upscale");
    if (up) { host.setRecipe(up); const hid = ed._countField.hidden; host.setRecipe(klein); if (!hid) throw new Error("the field shows for an upscaler"); }
    return { seeds, set: landed[0].vset };
} finally { ed.genSettings.count = 1; if (ed._countInput) ed._countInput.value = "1"; uninstall(); }
"""),
    # Cancel after the first: one plain layer, the run in flight stops and no more requests go
    ("cancel_after_the_first", HELPERS + """
host.setRecipe(%s);
const calls = [];
const orig = host.runProvider;
host.runProvider = function (e, o) { calls.push(o && o.countRun ? o.countRun.k : null); return orig.call(this, e, o); };
try {
    await run("select_rect", { doc, x: 1300, y: 420, w: 160, h: 160 });
    ed.activeLayerId = null;
    const h0 = ed.history.length;
    const p = run("generate", { doc, count: 3, timeout: 120 });
    for (let i = 0; i < 200 && calls.length < 2; i++) await wait(50);
    if (calls.length !== 2 || ed.history.length !== h0 + 1) throw new Error("before the cancel: " + JSON.stringify({ calls, landed: ed.history.length - h0 }));
    await wait(300);
    await run("cancel_run", { doc });
    const g = await p;
    await wait(2500);
    if (calls.length !== 2) throw new Error("more runs went: " + JSON.stringify(calls));
    if (ed.history.length !== h0 + 1) throw new Error("landed " + (ed.history.length - h0));
    const l = lastLayer();
    if (!l || l.vset || g.landed_as !== "layer") throw new Error("not one plain layer: " + JSON.stringify(l && { vset: l.vset }));
    if (g.count.stopped !== "cancel" || g.count.sent !== 1 || g.count.landed !== 1 || g.variants.length !== 1) throw new Error("count: " + JSON.stringify(g.count));
    if (ed.providerPending || ed._countRun) throw new Error("the document is still held");
    if (ed._variantReserved && ed._variantReserved.size) throw new Error("a reservation left");
    return { count: g.count, status: g.status };
} finally { host.runProvider = orig; host.setRecipe(%s); }
""" % (LOOP_SLOW, LOOP)),
]

CLEANUP = """
host.setRecipe(window.__prevRecipe || null);
try { await run("close_document", { doc: window.__v, force: true }); } catch (_) { /* gone */ }
return "ok";
"""

PRE = """(async () => {
    const commands = window.__cmds.commands, host = window.__host;
    const run = (n, a) => commands.run(n, a || {});
    const ednow = (id) => host.editors().find((e) => e.node.id === id);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const doc = window.__v;
    const ed = doc != null ? ednow(doc) : null;
    %s
})()"""


async def run_all(c):
    await c.eval("(async () => { window.__cmds = await import('./commands.js'); window.__host = (await import('./editor/host.js')).host; window.__v = null; await import('./shell.js'); return 1; })()")
    ok = True
    only = set(filter(None, os.environ.get("SCUMBLE_VARIANTS_ONLY", "").split(",")))
    for name, body in list(STEPS) + [("cleanup", CLEANUP)]:
        if only and name not in only and name not in ("setup", "cleanup"):
            continue
        try:
            res = await c.eval(PRE % body, timeout=600)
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

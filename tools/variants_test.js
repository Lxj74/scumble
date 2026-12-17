// Variants of a result layer, the pure rules (renderer/editor/variants.js, item 60 V1, docs/PLAN_VARIANTS.md §4, §5.2):
// the six invariants of normalizeVariants and its idempotence, the switch, join / split / keep / discard, the target rule
// over layers and history boxes, the queue's reservation. Plain Node: `node tools/variants_test.js`.
"use strict";

const path = require("path");
const { pathToFileURL } = require("url");

let failures = 0, checks = 0;
function check(name, ok, detail = "") {
    checks++;
    if (!ok) failures++;
    console.log(`[${ok ? "ok" : "FAIL"}] ${name}${detail ? ": " + detail : ""}`);
}

(async () => {
    // VARIANTS_MODULE: a mutated copy (a mutation round on a copy, so running instances keep the real file)
    const V = await import(pathToFileURL(process.env.VARIANTS_MODULE || path.join(__dirname, "..", "renderer", "editor", "variants.js")).href);
    const R = (id, extra = {}) => ({ id, name: id, kind: "result", role: "none", visible: true, opacity: 1, blend: "normal", locked: false, alphaLock: false, clip: false, group: null, ...extra });
    const ids = (a) => a.map((l) => l.id).join(" ");
    const snap = (a) => JSON.stringify(a);

    // --- the invariants ---
    {
        // rule 1: a set of one loses its fields
        const a = [R("base", { kind: "image" }), R("r1", { vset: "V1", vno: 1, vshown: true })];
        check("rule 1: a set of one becomes a plain layer", V.normalizeVariants(a) && !("vset" in a[1]) && !("vno" in a[1]) && !("vshown" in a[1]));
    }
    {
        // rule 2: none shown -> the highest vno; two shown -> the topmost
        const a = [R("a", { vset: "S", vno: 1 }), R("b", { vset: "S", vno: 3 }), R("c", { vset: "S", vno: 2 })];
        V.normalizeVariants(a);
        const shown = a.filter((l) => l.vshown);
        check("rule 2: none shown, the highest vno is shown", shown.length === 1 && shown[0].id === "b", ids(shown));
        const b = [R("a", { vset: "S", vno: 1, vshown: true }), R("b", { vset: "S", vno: 2, vshown: true })];
        V.normalizeVariants(b);
        const s2 = b.filter((l) => l.vshown);
        check("rule 2: two shown, the topmost keeps it", s2.length === 1 && s2[0].id === "b", ids(s2));
    }
    {
        // rule 3 and 4: hidden ones invisible, the block together below the shown one in vno order, group and clip shared
        const a = [R("x1", { vset: "S", vno: 2, visible: true, group: "G9", clip: true }), R("other"), R("x2", { vset: "S", vno: 3, vshown: true, group: "G1" }), R("top"), R("x0", { vset: "S", vno: 1 })];
        V.normalizeVariants(a);
        check("rule 4: the block sits together, shown on top, the rest in vno order", ids(a) === "other x1 x0 x2 top".replace("x1 x0", "x0 x1"), ids(a));
        check("rule 3: the hidden members are not visible", a.filter((l) => l.vset && !l.vshown).every((l) => l.visible === false));
        check("rule 4: the hidden members take the shown one's group and clip", a.filter((l) => l.vset).every((l) => l.group === "G1" && l.clip === false));
    }
    {
        // rule 5: a reference or a control layer leaves the set (rule 1 then applies to the rest)
        const a = [R("a", { vset: "S", vno: 1, role: "reference" }), R("b", { vset: "S", vno: 2, vshown: true })];
        V.normalizeVariants(a);
        check("rule 5: a reference leaves, the set of one dissolves", a.every((l) => !("vset" in l)));
        const b = [R("a", { vset: "S", vno: 1, kind: "paint" }), R("b", { vset: "S", vno: 2 }), R("c", { vset: "S", vno: 3, vshown: true })];
        V.normalizeVariants(b);
        check("rule 5: a paint layer leaves, the rest stays a set", !("vset" in b.find((l) => l.id === "a")) && b.filter((l) => l.vset === "S").length === 2);
    }
    {
        // rule 6: vno 1..n without gaps
        const a = [R("a", { vset: "S", vno: 4 }), R("b", { vset: "S", vno: 9, vshown: true })];
        V.normalizeVariants(a);
        check("rule 6: vno renumbered 1..n", a.map((l) => l.vno).join(",") === "1,2");
    }
    {
        // idempotence and a sound state left alone
        const a = [R("base", { kind: "image" }), R("x0", { vset: "S", vno: 3 }), R("p"), R("x1", { vset: "S", vno: 1, vshown: true }), R("y0", { vset: "T", vno: 1 }), R("y1", { vset: "T", vno: 2 })];
        V.normalizeVariants(a);
        const once = snap(a);
        check("idempotent: a second pass changes nothing", V.normalizeVariants(a) === false && snap(a) === once);
        const plain = [R("a"), R("b")];
        check("a stack without sets is left alone", V.normalizeVariants(plain) === false && snap(plain) === snap([R("a"), R("b")]));
        check("an empty vset string is stripped", (() => { const c = [R("a", { vset: "", vno: 1 })]; V.normalizeVariants(c); return !("vset" in c[0]) && !("vno" in c[0]); })());
    }

    // --- rows ---
    {
        const a = [R("x0", { vset: "S", vno: 1, visible: false }), R("x1", { vset: "S", vno: 2, vshown: true }), R("p")];
        check("rowLayers skips hidden members", ids(V.rowLayers(a)) === "x1 p");
        check("isHiddenVariant", V.isHiddenVariant(a[0]) && !V.isHiddenVariant(a[1]) && !V.isHiddenVariant(a[2]));
        check("rowOf a hidden member is the shown one", V.rowOf(a, a[0]) === a[1] && V.rowOf(a, a[2]) === a[2]);
    }

    // --- the switch ---
    {
        const a = [R("base", { kind: "image" }), R("x1", { vset: "S", vno: 1 }), R("x2", { vset: "S", vno: 2 }), R("x3", { vset: "S", vno: 3, vshown: true, name: "Result 1", opacity: 0.5, blend: "multiply", locked: false, alphaLock: true }), R("top")];
        V.normalizeVariants(a);
        const r = V.switchVariant(a, a.find((l) => l.id === "x1"));
        const x1 = a.find((l) => l.id === "x1"), x3 = a.find((l) => l.id === "x3");
        check("switch: answers from and to", r && r.from === x3 && r.to === x1);
        check("switch: the new one on top of the block, the others below in vno order", ids(a) === "base x2 x3 x1 top", ids(a));
        check("switch: the shared fields handed on", x1.name === "Result 1" && x1.opacity === 0.5 && x1.blend === "multiply" && x1.alphaLock === true && x1.visible === true);
        check("switch: the old one hidden without vshown", x3.visible === false && !x3.vshown && x1.vshown === true);
        check("switch: the state is normal (a pass changes nothing)", V.normalizeVariants(a) === false);
        check("switch to the shown one is null", V.switchVariant(a, x1) === null);
        check("variantAt step +1", V.variantAt(a, "S", { step: 1 }).id === "x2", V.variantAt(a, "S", { step: 1 }).id);
        check("variantAt step -1 wraps to the last", V.variantAt(a, "S", { step: -1 }).id === "x3");
        check("variantAt k", V.variantAt(a, "S", { k: 2 }).id === "x2");
        // the eye off travels too: a set whose row is hidden stays hidden after a switch
        x1.visible = false;
        V.switchVariant(a, a.find((l) => l.id === "x2"));
        check("switch with the row's eye off keeps it off", a.find((l) => l.id === "x2").visible === false && a.find((l) => l.id === "x2").vshown);
    }

    // --- join / split / keep / discard ---
    {
        const a = [R("base", { kind: "image" }), R("r1", { name: "Result 1" }), R("p", { kind: "paint" }), R("r2", { name: "Result 2", opacity: 0.7 }), R("top")];
        check("join refuses one row", typeof V.joinVariants(a, [a[1]], "J") === "string" && !("vset" in a[1]));
        check("join refuses a paint layer", typeof V.joinVariants(a, [a[1], a[2]], "J") === "string" && !("vset" in a[1]));
        check("join of two result rows", V.joinVariants(a, [a[1], a[3]], "J") === "J");
        const r1 = a.find((l) => l.id === "r1"), r2 = a.find((l) => l.id === "r2");
        check("join: the topmost shown, the other below it", ids(a) === "base p r1 r2 top" && r2.vshown && !r1.vshown && r1.visible === false, ids(a));
        check("join: vno from the bottom, shared fields from the top", r1.vno === 1 && r2.vno === 2 && r1.name === "Result 2" && r1.opacity === 0.7);
        check("join leaves a normal state", V.normalizeVariants(a) === false);
        // a set joins with all its members
        const r3 = R("r3", { name: "Result 3" });
        a.splice(1, 0, r3);
        check("join of a set's row and another row takes every member", V.joinVariants(a, [r2, r3], "K") === "K" && a.filter((l) => l.vset === "K").length === 3);
        check("join: the set's shown stays shown (it was the topmost)", r2.vshown && V.membersOf(a, "K").map((l) => l.id).join(" ") === "r3 r1 r2", V.membersOf(a, "K").map((l) => l.id).join(" "));
        // discard the shown: the next lower is shown at its place
        const d = V.discardVariant(a, "K");
        check("discard the shown: the next lower vno shown", d && d.removed === r2 && d.shown === r1 && r1.vshown && r1.visible === true && !a.includes(r2));
        check("discard: r1 sits where r2 sat, vno renumbered", ids(a) === "base p r3 r1 top" && V.membersOf(a, "K").map((l) => l.vno).join(",") === "1,2", ids(a));
        check("discard leaves a normal state", V.normalizeVariants(a) === false);
        // discard of the first when shown: the next higher
        V.switchVariant(a, r3);
        const d2 = V.discardVariant(a, "K");
        check("discard the first while shown: the next higher shown, a set of one plain", d2.removed === r3 && d2.shown === r1 && !("vset" in r1) && r1.visible === true);
    }
    {
        const a = [R("x1", { vset: "S", vno: 1, visible: false }), R("x2", { vset: "S", vno: 2, visible: false }), R("x3", { vset: "S", vno: 3, vshown: true })];
        const removed = V.keepVariant(a, "S");
        check("keep: the others leave, the shown one is plain", removed.length === 2 && ids(a) === "x3" && !("vset" in a[0]) && a[0].visible === true);
        const b = [R("x1", { vset: "S", vno: 1, visible: false }), R("x2", { vset: "S", vno: 2, vshown: true })];
        V.splitVariants(b, "S", (l) => (l.id === "x1" ? "Result 7" : null));
        check("split: plain layers where they are, hidden stay hidden, named by history", ids(b) === "x1 x2" && b.every((l) => !("vset" in l)) && b[0].visible === false && b[1].visible === true && b[0].name === "Result 7" && b[1].name === "x2");
        const c = [R("x1", { vset: "S", vno: 1, visible: false }), R("x2", { vset: "S", vno: 2, vshown: true }), R("x3", { vset: "S", vno: 3, visible: false })];
        V.normalizeVariants(c);
        const dd = V.discardVariant(c, "S", c.find((l) => l.id === "x1"));
        check("discard a hidden member: the shown one stays, vno renumbered", dd.removed.id === "x1" && dd.shown.id === "x2" && c.find((l) => l.id === "x2").vshown && V.membersOf(c, "S").map((l) => l.id + ":" + l.vno).join(" ") === "x2:1 x3:2", V.membersOf(c, "S").map((l) => l.id + ":" + l.vno).join(" "));
    }

    // --- the target rule ---
    {
        const box = [10, 20, 300, 200];
        const layers = [R("base", { kind: "image" }), R("r1"), R("r2"), R("ref", { role: "reference" }), R("p", { kind: "paint" })];
        const history = [
            { layerId: "r1", x: 10, y: 20, w: 300, h: 200 },
            { layerId: "r2", x: 10.2, y: 20, w: 300, h: 199.7 },
            { layerId: "p", x: 10, y: 20, w: 300, h: 200 },
        ];
        let t = V.variantTarget({ layers, history, box, activeId: null });
        check("target: the topmost candidate", t.target && t.target.id === "r2" && t.of === "r2" && t.set === null && !t.explicit);
        t = V.variantTarget({ layers, history, box, activeId: "r1" });
        check("target: the active row first", t.target.id === "r1");
        t = V.variantTarget({ layers, history, box, activeId: "r1", as: "layer" });
        check("target: as layer gives none", t.target === null);
        t = V.variantTarget({ layers, history, box, as: "off" });
        check("target: the setting off gives none", t.target === null);
        t = V.variantTarget({ layers, history, box: [10, 20, 301, 200] });
        check("target: another box gives none", t.target === null);
        t = V.variantTarget({ layers, history, box, isLocked: (l) => l.id === "r2" });
        check("target: a locked row is no candidate", t.target.id === "r1");
        t = V.variantTarget({ layers, history: [{ layerId: "r1", x: 10, y: 20, w: 300, h: 200, xf: [1, 0, 0, 1, 0, 0] }], box });
        check("target: an entry with xf is no box to match", t.target === null);
        t = V.variantTarget({ layers, history: [], box, as: "variant", activeId: "r1" });
        check("target: as variant without a candidate takes the active result layer", t.target.id === "r1" && t.explicit);
        t = V.variantTarget({ layers, history: [], box, as: "variant", activeId: "p" });
        check("target: as variant on a paint layer is refused", typeof t.refused === "string" && !t.target);
        // V6's review: one crop box, two selections apart (a small one grown to the model's least size): no target
        const hs = [{ layerId: "r1", x: 0, y: 0, w: 512, h: 512, sel: [20, 20, 60, 60] }];
        t = V.variantTarget({ layers, history: hs, box: [0, 0, 512, 512], sel: [90, 140, 130, 180] });
        check("target: another area with the same crop box gives none", t.target === null);
        t = V.variantTarget({ layers, history: hs, box: [0, 0, 512, 512], sel: [25, 22, 70, 64] });
        check("target: the same area selected again joins", t.target && t.target.id === "r1");
        t = V.variantTarget({ layers, history: [{ layerId: "r1", x: 0, y: 0, w: 512, h: 512 }], box: [0, 0, 512, 512], sel: [90, 140, 130, 180] });
        check("target: an entry without sel, the box alone", t.target && t.target.id === "r1");
        {
            const c = [R("m1", { vset: "S", vno: 1, visible: false }), R("m2", { vset: "S", vno: 2, vshown: true, opacity: 0.4, blend: "multiply" })];
            V.normalizeVariants(c);
            check("normalize: a hidden member takes the row's opacity and blend mode", c[0].opacity === 0.4 && c[0].blend === "multiply" && c[0].visible === false && c[1].vshown, JSON.stringify(c.map((l) => [l.id, l.opacity, l.blend, l.visible])));
        }
        check("sameArea", V.sameArea([0, 0, 10, 10], [5, 0, 15, 10]) && !V.sameArea([0, 0, 10, 10], [6, 0, 16, 10]) && V.sameArea(null, [1, 1, 2, 2]) && V.sameArea([0, 0, 100, 100], [10, 10, 20, 20]));
        {
            const q2 = new V.VariantReservations();
            let k = 0;
            const a1 = q2.reserve([0, 0, 512, 512], () => "Q" + ++k, [20, 20, 60, 60]);
            const a2 = q2.reserve([0, 0, 512, 512], () => "Q" + ++k, [90, 140, 130, 180]);
            const a3 = q2.reserve([0, 0, 512, 512], () => "Q" + ++k, [20, 20, 60, 60]);
            check("reservations: two areas with one crop box are two sets", a1 !== a2 && a1 === a3, [a1, a2, a3].join(" "));
        }
        // a set: the box of any member's entry counts, the target is the row
        const sl = [R("base", { kind: "image" }), R("m1", { vset: "S", vno: 1, visible: false }), R("m2", { vset: "S", vno: 2, vshown: true })];
        t = V.variantTarget({ layers: sl, history: [{ layerId: "m1", x: 10, y: 20, w: 300, h: 200 }], box, activeId: "m1" });
        check("target: a hidden member's entry finds the set's row", t.target && t.target.id === "m2" && t.set === "S" && t.of === null);
    }

    // --- the queue's reservation ---
    {
        const q = new V.VariantReservations();
        let n = 0;
        const make = () => "V" + (++n);
        const a = q.reserve([10, 20, 300, 200], make);
        const b = q.reserve([10, 20, 300, 200], make);
        const c = q.reserve([0, 0, 50, 50], make);
        check("reserve: one id per box while runs are out", a === b && a !== c && q.size === 2);
        check("reserve: no layer before the first landing", q.layerOf(a) === null);
        q.record(a, "L1");
        q.record(a, "L2");
        check("record: the first landing's layer is kept", q.layerOf(a) === "L1");
        q.settle(a);
        check("settle: still reserved while a run is out", q.layerOf(a) === "L1" && q.reserve([10, 20, 300, 200], make) === a);
        q.settle(a); q.settle(a);
        check("settle: the reservation ends with its last run", q.layerOf(a) === null && q.size === 1);
        check("reserve after the end: a new id", q.reserve([10, 20, 300, 200], make) !== a);
    }

    console.log(`${checks - failures}/${checks} checks passed`);
    console.log(failures ? "FAIL" : "PASS");
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); console.log("FAIL"); process.exit(1); });

// Variants of a result layer, the app's side of a run (item 60 V2, docs/PLAN_VARIANTS.md §5.2): where a run lands is
// decided here, at the click, from the pure rule in variants.js; the editor acts on what the landing carries
// (`r.variant`, inpaint_ed_layers.js addResults). The node's host has none of this: its runs land as before (Q14).

import { planBox, planFrame } from "./stitch.js";
import { VariantReservations, membersOf, variantTarget } from "./variants.js";
import { refusal } from "./inpaint_status.js";

export const HostVariantsPart = {
    /**
     * The box a run will land at (§5.2 step 2): the crop planned the run's way (the node's for a local recipe, whose
     * cropLimits are null), an area's own crop for one area of Each area on the user's ComfyUI, the whole picture without
     * a selection.
     */
    variantBox(editor, area = null) {
        const limits = this.cropLimits();
        if (area) {
            if (!limits && Array.isArray(area.crop)) return area.crop.slice(0, 4);
            const b = area.bounds();
            if (b) { const p = planBox(editor, this.nodeParams, limits, b); return [p.x, p.y, p.w, p.h]; }
        }
        const p = planFrame(editor, this.nodeParams, limits);
        return p ? [p.x, p.y, p.w, p.h] : [0, 0, editor.width, editor.height];
    },

    /**
     * Where a run of the click lands (§5.2): null (a new layer, as before), or `{ set, of, box, reserve, explicit, omit }`
     * that travels with the run to its landing. `as`: "variant" / "layer" from the click or the agent, else the document's
     * setting (`genSettings.variants`, "auto" or "off"). With no target a set id is reserved for the box (step 5), so runs
     * on one box while one is still out share it; the caller settles it (`variantSettle`) when the run fails or is
     * cancelled, the landing when it lands. Refuses `as` "variant" without a result layer to add to.
     */
    variantPlan(editor, { area = null, as = null } = {}) {
        const want = as === "variant" || as === "layer" ? as : (editor.genSettings && editor.genSettings.variants === "off" ? "off" : "auto");
        if (want === "layer" || want === "off") return null;
        const box = this.variantBox(editor, area);
        const t = variantTarget({
            layers: editor.layers, history: editor.history, box, activeId: editor.activeLayerId,
            isLocked: (l) => editor.isLocked(l), as: want,
        });
        if (t.refused) throw refusal(`${t.refused}.`);
        if (t.target) {
            const members = t.set ? membersOf(editor.layers, t.set) : [t.target];
            return { set: t.set, of: t.of, box, reserve: null, explicit: !!t.explicit, omit: members.map((l) => l.id) };
        }
        const res = editor._variantReserved || (editor._variantReserved = new VariantReservations());
        const reserve = res.reserve(box, () => editor.newVariantSetId());
        // a run before this one on the box has landed already: its layer is the target, left out of the crop as well
        const first = res.layerOf(reserve);
        const firstLayer = first ? editor.layers.find((l) => l.id === first) : null;
        const omit = firstLayer ? (firstLayer.vset ? membersOf(editor.layers, firstLayer.vset) : [firstLayer]).map((l) => l.id) : [];
        return { set: null, of: null, box, reserve, explicit: false, omit };
    },

    /**
     * The layers a run of `v` leaves out of the picture it reads, as they are now (§5.2 step 7: the finish's read; the
     * user may have switched or discarded one meanwhile): the target's members.
     */
    variantOmitNow(editor, v) {
        if (!v) return [];
        let row = null;
        if (v.set) row = editor.layers.find((l) => l.vset === v.set) || null;
        if (!row && v.of) row = editor.layers.find((l) => l.id === v.of) || null;
        if (!row && v.reserve && editor._variantReserved) {
            const id = editor._variantReserved.layerOf(v.reserve);
            row = id ? editor.layers.find((l) => l.id === id) || null : null;
        }
        if (!row) return [];
        return (row.vset ? membersOf(editor.layers, row.vset) : [row]).map((l) => l.id);
    },

    /** A run of `v` ended without landing (refused, failed, cancelled): its reservation lets go of it. */
    variantSettle(editor, v) {
        if (v && v.reserve && !v.settled && editor._variantReserved) { v.settled = true; editor._variantReserved.settle(v.reserve); }
    },
};

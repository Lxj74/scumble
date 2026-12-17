// Variants of a result layer, the app's side of a run (item 60 V2, docs/PLAN_VARIANTS.md §5.2): where a run lands is
// decided here, at the click, from the pure rule in variants.js; the editor acts on what the landing carries
// (`r.variant`, inpaint_ed_layers.js addResults). The node's host has none of this: its runs land as before (Q14).

import { planBox, planFrame } from "./stitch.js";
import { VariantReservations, canBeMember, membersOf, variantTarget } from "./variants.js";
import { failKind, isCancel, refusal } from "./inpaint_status.js";
import { randomSeed } from "./inpaint_backends.js";
import { sameRecipe } from "./eacharea.js";

/** The most runs one click makes (the Count beside Generate, §12 C). */
export const COUNT_MAX = 8;

/** The count asked, a whole number 1-8 (a stored value out of range or not a number reads as 1). */
export function countOf(v) {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.max(1, Math.min(COUNT_MAX, n)) : 1;
}

/** Whether the count applies to a Generate with recipe `r`: an edit of the selection, not an upscale, the pass or a text-to-image graph. */
export function countApplies(r) {
    return !!r && r.task !== "upscale" && r.task !== "pass" && r.edit !== false;
}

const COUNT_TITLE = "Count: how many runs one Generate makes on the same area, each with its own seed (1-8). They land as variants of one layer (or as that many layers when Same area again is a new layer, or with Shift). An API provider charges each run.";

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
        // the selection's own bounds: two areas with one crop box are told apart by them (V6's review)
        const b = area ? area.bounds() : (typeof editor.getBounds === "function" ? editor.getBounds() : null);
        const sel = Array.isArray(b) && b.length >= 4 ? b.slice(0, 4).map(Number) : null;
        const t = variantTarget({
            layers: editor.layers, history: editor.history, box, sel, activeId: editor.activeLayerId,
            isLocked: (l) => editor.isLocked(l), as: want,
        });
        if (t.refused) throw refusal(`${t.refused}.`);
        if (t.target) {
            const members = t.set ? membersOf(editor.layers, t.set) : [t.target];
            return { set: t.set, of: t.of, box, sel, reserve: null, explicit: !!t.explicit, omit: members.map((l) => l.id) };
        }
        const res = editor._variantReserved || (editor._variantReserved = new VariantReservations());
        const reserve = res.reserve(box, () => editor.newVariantSetId(), sel);
        // a run before this one on the box has landed already: its layer is the target, left out of the crop as well
        const first = res.layerOf(reserve);
        // ... while it can still take a variant: a layer locked or turned into a reference since stays in the picture
        const found = first ? editor.layers.find((l) => l.id === first) : null;
        const firstLayer = found && canBeMember(found) && !editor.isLocked(found) ? found : null;
        const omit = firstLayer ? (firstLayer.vset ? membersOf(editor.layers, firstLayer.vset) : [firstLayer]).map((l) => l.id) : [];
        return { set: null, of: null, box, sel, reserve, explicit: false, omit };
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

    // ---- the count (§12 C) ----------------------------------------------------------------------------

    /**
     * How many runs a click makes: `opts.count` (the agent's, Each area's), else the document's Count
     * (`genSettings.count`, which rides in `gen`); 1 for a recipe the count does not apply to (an upscale, the pass, a
     * text-to-image graph) and for Generate new's fresh canvas (`_newBoxes`).
     */
    runCount(editor, opts = {}) {
        const n = countOf(opts.count != null ? opts.count : editor.genSettings && editor.genSettings.count);
        if (n <= 1 || !countApplies(this.recipe) || editor._newBoxes) return 1;
        return n;
    },

    /**
     * One click with a count of `n` (§12 C): n runs on the same area, each with its own seed (the seed field's for the
     * first; then a random one each while *random* is on, else the seed + 1, + 2 ..., so a set can be made again). An API
     * recipe's runs go one after another (one API run per document), each landed before the next is sent, and its first
     * landing is the layer the later ones join (the rule at the click finds it on the box); a recipe on the user's
     * ComfyUI queues all n at once, which share the box's reservation (host_variants.variantPlan). The runs stop when
     * Cancel comes (`_countRun.cancelled`; the run in flight is cancelled as always), the tab closes, the recipe or the
     * area's box changes, or a run fails after the first. A refusal or failure of the first run throws as a single run's
     * would; after that the landed runs stay and the status line says what stopped. `editor.lastCount` keeps
     * `{ asked, sent, stopped, error, seeds, promptIds }` for the generate command.
     */
    async generateCount(editor, opts, n) {
        const r = this.recipe;
        const remote = !!r && r.kind === "provider";
        const area = opts.area || null;
        const seq = { n, k: 0, cancelled: false };
        const out = { asked: n, sent: 0, stopped: null, error: null, seeds: [], promptIds: [] };
        editor.lastCount = out;
        editor._countRun = seq;
        const seed0 = Math.max(0, Math.floor(+editor.genSettings.seed) || 0);
        const random = !!editor.genSettings.seedRandom;
        const box0 = this.variantBox(editor, area).join(",");
        let last = null;
        try {
            for (let k = 1; k <= n; k++) {
                if (k > 1) {
                    if (seq.cancelled) { out.stopped = "cancel"; break; }
                    if (!this._editors.includes(editor) || editor._destroyed) { out.stopped = "closed"; break; }
                    if (!sameRecipe(this.recipe, r)) { out.stopped = "recipe"; break; }
                    if (this.variantBox(editor, area).join(",") !== box0) { out.stopped = "area"; break; }
                    const seed = random ? randomSeed() : (seed0 + k - 1) % 4294967296;
                    editor.genSettings.seed = seed;
                    if (editor.seedInput) editor.seedInput.value = seed;
                }
                seq.k = k;
                const seed = editor.genSettings.seed;
                try {
                    last = await this.queueGenerateOne(editor, { ...opts, countRun: { k, n } });
                } catch (err) {
                    if (k === 1) throw err;
                    out.stopped = isCancel(err) || seq.cancelled ? "cancel" : "failed";
                    out.error = err;
                    break;
                }
                // a provider run that found its tab closed lands nothing and goes no further
                if (last && last.closed) { out.stopped = "closed"; break; }
                out.sent = k;
                out.seeds.push(seed);
                if (last && last.prompt_id != null) out.promptIds.push(last.prompt_id);
            }
        } finally {
            if (editor._countRun === seq) editor._countRun = null;
            // a fixed seed goes back to the one the count started from, so the next click is not run n's seed again (a
            // paid duplicate of the last variant) and the same click makes the same set (V6's review)
            if (!random && n > 1 && this._editors.includes(editor)) {
                editor.genSettings.seed = seed0;
                if (editor.seedInput) editor.seedInput.value = seed0;
            }
        }
        if (out.stopped === "closed" || !this._editors.includes(editor)) return last;
        const left = n - out.sent;
        const why = {
            cancel: "Cancel came",
            recipe: "the recipe changed",
            area: "the selection changed",
            failed: `run ${out.sent + 1} failed: ${out.error && out.error.message ? out.error.message : out.error}`,
        }[out.stopped];
        if (why) {
            const kind = out.stopped === "failed" ? failKind(out.error) : "info";
            const done = remote ? `${out.sent} of ${n} runs landed` : `${out.sent} of ${n} runs were queued`;
            // a fresh line: the one before is run k's "Sending crop ..."; a cancel's own words (what the provider was told) after it
            const said = out.stopped === "cancel" && out.error && out.error.message ? ` (${out.error.message})` : "";
            editor.setStatus(`${done}; ${why}, so ${left === 1 ? "the last one was" : `the other ${left} were`} not sent${said}.`, kind);
        } else if (!remote) {
            editor.setStatus(`${editor.status} Queued ${n} runs on the same area (seeds ${out.seeds.join(", ")}).`.trim(), editor.statusKind || "info");
        }
        return last;
    },

    /** The Count beside Generate (§12 C): a field 1-8, per document in `genSettings.count`; shown only where it applies. */
    buildCountField(editor) {
        const btn = editor.generateBtn;
        if (!btn || editor._countInput) return;
        const lab = document.createElement("label");
        lab.className = "ipc-count";
        lab.title = COUNT_TITLE;
        const x = document.createElement("span");
        x.textContent = "×";
        lab.appendChild(x);
        const input = document.createElement("input");
        input.type = "number"; input.className = "ipc-num";
        input.min = "1"; input.max = String(COUNT_MAX); input.step = "1";
        input.title = COUNT_TITLE;
        input.setAttribute("aria-label", "Count");
        input.value = String(countOf(editor.genSettings.count));
        input.addEventListener("keydown", (e) => e.stopPropagation());
        input.addEventListener("change", () => {
            const v = countOf(input.value);
            input.value = String(v);
            editor.genSettings.count = v;
            editor.notifyChanged();
        });
        lab.appendChild(input);
        btn.after(lab);
        editor._countInput = input;
        editor._countField = lab;
        // the editor's syncGenControls (a document opened, an undo of the generation values) calls it; the node's host sets none
        editor._countSync = () => this.syncCountField(editor);
        this.syncCountField(editor);
    },

    /** The field as the document's value and the recipe say (hidden for an upscaler, the pass, a text-to-image graph). */
    syncCountField(editor) {
        if (!editor || !editor._countInput) return;
        editor._countInput.value = String(countOf(editor.genSettings.count));
        editor._countField.hidden = !countApplies(this.recipe);
    },
};

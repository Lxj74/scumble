// Variants of a result layer, the editor's side without UI (item 60 V1, docs/PLAN_VARIANTS.md §4, §6.2, §6.3): the
// rows, the switch with its merged undo step, join / split / keep / discard. The rules are variants.js'; this part
// holds the checks, the undo steps and the redraws. Every operation is one "layers" step.

import {
    rowLayers, isHiddenVariant, isMember, membersOf, rowOf, variantAt, switchVariant, joinVariants, splitVariants,
    keepVariant, discardVariant, canBeMember,
} from "./variants.js";

export class VariantsPart {
    /** The panel's rows: every layer but a set's hidden members. */
    rowLayers() {
        return rowLayers(this.layers);
    }

    isHiddenVariant(l) {
        return isHiddenVariant(l);
    }

    /** The row a layer belongs to (a hidden member's shown member). */
    variantRow(l) {
        return l ? rowOf(this.layers, l) : null;
    }

    /** A set's members in vno order, or [l] for a plain layer. */
    variantMembers(l) {
        return l && isMember(l) ? membersOf(this.layers, l.vset) : l ? [l] : [];
    }

    /** { set, shown: k, count: n, items } for a member, null for a plain layer. */
    variantInfo(l) {
        if (!l || !isMember(l)) return null;
        const members = membersOf(this.layers, l.vset);
        const entry = (m) => this.history.find((h) => h.layerId === m.id) || null;
        return {
            set: l.vset,
            shown: (members.find((m) => m.vshown) || {}).vno || 0,
            count: members.length,
            items: members.map((m) => {
                const h = entry(m);
                return { id: m.id, index: m.vno, shown: !!m.vshown, seed: h && h.seed != null ? h.seed : null, mode: h ? h.mode || null : null, prompt: h && h.prompt ? String(h.prompt).slice(0, 120) : "" };
            }),
        };
    }

    newVariantSetId() {
        this._variantCounter = (this._variantCounter || 0) + 1;
        return "V" + Date.now().toString(36) + this._variantCounter;
    }

    /** Why a set's row cannot change now, or null. */
    variantBusy(row) {
        if (!row) return "No layer.";
        if (this.isLocked(row)) return `${row.name} is locked. Unlock it first.`;
        if (this.removePending || this.healPending || this.liquifyPending) return "Finish the stroke first.";
        if (this.gestureHeld()) return "Let go of the mouse first.";
        return null;
    }

    /** After an operation on a set: the run's caches, the panels, the picture. */
    variantsChanged(status, kind = "info") {
        this.uploaded.baseHash = null;
        this.uploaded.controlHash = null;
        this.refsMutated();
        this.renderLayers(); this.renderHistory(); this.draw(); this.drawThumb(); this.notifyChanged();
        if (status) this.setStatus(status, kind);
    }

    /**
     * Show another variant of `layer`'s set (§6.2): `k` (its vno) or `{ step: +1 / -1 }`, or a member itself. Switches
     * in a row on one set are one undo step, until any other step, an undo or a redo. Returns the member shown, or null.
     */
    showVariant(layer, arg) {
        if (!layer || !isMember(layer)) { this.setStatus("That layer has no variants.", "info"); return null; }
        const row = rowOf(this.layers, layer);
        const busy = this.variantBusy(row);
        if (busy) { this.setStatus(busy, "info"); return null; }
        const to = arg && typeof arg === "object" && !("step" in arg) ? arg
            : variantAt(this.layers, layer.vset, Number.isInteger(arg) ? { k: arg } : { step: arg && arg.step != null ? arg.step : 1 });
        if (!to || to.vset !== layer.vset) { this.setStatus("No such variant.", "info"); return null; }
        if (to.vshown) return to;
        if (this.pending) this.cancelPending();
        const set = layer.vset;
        const top = this.undo[this.undo.length - 1];
        if (!(top && top.variantSet === set && top.variantGen === this.historyGen)) {
            const snap = this.snapshot({ kind: "layers", label: `Show variant ${to.vno}` });
            if (snap) {
                this.pushUndoSnapshot(snap);
                snap.variantSet = set;
                snap.variantGen = this.historyGen;
            }
        } else top.label = `Show variant ${to.vno}`;
        const r = switchVariant(this.layers, to);
        if (!r) return null;
        if (this.maskView && this.maskView.id === r.from.id) this.maskView = null;
        if (this.activeLayerId === r.from.id) this.activeLayerId = r.to.id;
        if (this.layerSel && this.layerSel.has(r.from.id)) { this.layerSel.delete(r.from.id); this.layerSel.add(r.to.id); }
        const h = this.history.find((e) => e.layerId === r.to.id);
        const n = membersOf(this.layers, set).length;
        this.variantsChanged(`${r.to.name}: variant ${r.to.vno} of ${n}${h && h.seed != null ? `, seed ${h.seed}` : ""}${h && h.via ? ` (${h.via})` : ""}.`);
        return r.to;
    }

    /** Join two or more result rows into one set (§6.3). Returns the set id or null. */
    joinAsVariants(layers) {
        const rows = [...new Set((layers || []).filter(Boolean).map((l) => rowOf(this.layers, l)))];
        if (rows.length < 2) { this.setStatus("Select two or more result layers to join.", "info"); return null; }
        if (!rows.every(canBeMember)) { this.setStatus("Only result layers can be joined as variants.", "info"); return null; }
        for (const r of rows) { const b = this.variantBusy(r); if (b) { this.setStatus(b, "info"); return null; } }
        if (this.pending && rows.some((r) => this.variantMembers(r).includes(this.pending.layer))) this.cancelPending();
        this.pushUndo({ kind: "layers", label: "Join as variants" });
        const id = joinVariants(this.layers, rows, this.newVariantSetId());
        if (typeof id !== "string" || !id.startsWith("V")) { this.setStatus(id, "info"); return null; }
        this.normalizeGroups();
        const shown = this.layers.find((l) => l.vset === id && l.vshown);
        if (shown) { this.activeLayerId = shown.id; this.layerSel = new Set(); }
        this.variantsChanged(`${shown ? shown.name : "The layers"}: ${membersOf(this.layers, id).length} variants. Ctrl+Z takes it back.`);
        return id;
    }

    /** Every member a plain layer where it is (§6.3); the picture does not change. */
    splitVariants(layer) {
        if (!layer || !isMember(layer)) { this.setStatus("That layer has no variants.", "info"); return false; }
        const row = rowOf(this.layers, layer);
        const busy = this.variantBusy(row);
        if (busy) { this.setStatus(busy, "info"); return false; }
        this.pushUndo({ kind: "layers", label: "Split variants" });
        const nameOf = (l) => { const h = this.history.find((e) => e.layerId === l.id); return l.vshown ? null : h && h.name ? h.name : null; };
        const members = splitVariants(this.layers, layer.vset, nameOf);
        this.variantsChanged(`${row.name}: split into ${members.length} layers (the hidden ones stay hidden). Ctrl+Z takes it back.`);
        return true;
    }

    /** Keep only the shown variant (§6.3). */
    keepVariant(layer) {
        if (!layer || !isMember(layer)) { this.setStatus("That layer has no variants.", "info"); return false; }
        const row = rowOf(this.layers, layer);
        const busy = this.variantBusy(row);
        if (busy) { this.setStatus(busy, "info"); return false; }
        const others = membersOf(this.layers, layer.vset).filter((l) => l !== row);
        if (this.pending && others.includes(this.pending.layer)) this.cancelPending();
        this.pushUndo({ kind: "layers", label: "Keep this variant" });
        const removed = keepVariant(this.layers, layer.vset);
        this.dropVariantRefs(removed);
        this.variantsChanged(`${row.name}: kept this variant, ${removed.length} other${removed.length === 1 ? "" : "s"} discarded. Ctrl+Z takes it back.`);
        return true;
    }

    /** Discard one variant, the shown one by default (§6.3); the next lower one is shown. */
    discardVariant(layer, member = null) {
        if (!layer || !isMember(layer)) { this.setStatus("That layer has no variants.", "info"); return false; }
        const row = rowOf(this.layers, layer);
        const busy = this.variantBusy(row);
        if (busy) { this.setStatus(busy, "info"); return false; }
        const gone = member || row;
        if (gone.vset !== layer.vset) { this.setStatus("No such variant.", "info"); return false; }
        if (this.pending && this.pending.layer === gone) this.cancelPending();
        this.pushUndo({ kind: "layers", label: "Discard variant" });
        const r = discardVariant(this.layers, layer.vset, gone);
        if (!r) return false;
        this.dropVariantRefs([r.removed]);
        if (this.activeLayerId === r.removed.id) this.activeLayerId = r.shown ? r.shown.id : null;
        const left = r.shown && isMember(r.shown) ? membersOf(this.layers, r.shown.vset).length : 0;
        this.variantsChanged(`Variant discarded${r.shown ? `; ${r.shown.name} shows ${left ? `variant ${r.shown.vno} of ${left}` : "its last variant, a plain layer now"}` : ""}. Ctrl+Z takes it back.`);
        return true;
    }

    /** Members that left the stack: the active id, the selection and a mask view let go of them. */
    dropVariantRefs(removed) {
        const ids = new Set(removed.map((l) => l.id));
        if (this.layerSel) for (const id of ids) this.layerSel.delete(id);
        if (this.maskView && ids.has(this.maskView.id)) this.maskView = null;
        if (ids.has(this.activeLayerId)) this.activeLayerId = null;
    }
}

// Variants of a result layer, the editor's side without UI (item 60 V1, docs/PLAN_VARIANTS.md §4, §6.2, §6.3): the
// rows, the switch with its merged undo step, join / split / keep / discard. The rules are variants.js'; this part
// holds the checks, the undo steps and the redraws. Every operation is one "layers" step.

import {
    rowLayers, isHiddenVariant, isMember, membersOf, rowOf, variantAt, switchVariant, joinVariants, splitVariants,
    keepVariant, discardVariant, canBeMember, shownOf, sameBox,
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

    /**
     * The stack indexes [lo, hi] a layer's block takes: its set's members (together after the normalization, the shown
     * one at hi), or the layer alone. Moves step past a block as one (§6.3).
     */
    variantSpan(l) {
        const i = this.layers.indexOf(l);
        if (i < 0 || !isMember(l)) return [i, i];
        let lo = i, hi = i;
        for (const m of membersOf(this.layers, l.vset)) { const j = this.layers.indexOf(m); lo = Math.min(lo, j); hi = Math.max(hi, j); }
        return [lo, hi];
    }

    /** Layers with every member of each set among them (a row stands for its set: delete takes them all). */
    withVariantMembers(layers) {
        const out = new Set();
        for (const l of layers || []) {
            if (!l) continue;
            out.add(l);
            if (isMember(l)) for (const m of membersOf(this.layers, l.vset)) out.add(m);
        }
        return this.layers.filter((l) => out.has(l));
    }

    /** A set's hidden members (the row's own): what a merge of the row drops. */
    hiddenMembersOf(l) {
        return l && isMember(l) ? membersOf(this.layers, l.vset).filter((m) => !m.vshown && m !== l) : [];
    }

    /** The variant before (-1) or after (+1) on the active row (Alt+, / Alt+.). */
    stepVariant(dir) {
        const l = this.activeLayer();
        if (!l || !isMember(l)) { this.setStatus(l ? `${l.name} has no variants.` : "Select a layer with variants.", "info"); return null; }
        return this.showVariant(l, { step: dir < 0 ? -1 : 1 });
    }

    /** The "◀ k/n ▶" control of a set's row (§6.1). */
    buildVariantControl(layer) {
        const info = this.variantInfo(layer);
        const box = document.createElement("span");
        box.className = "ipc-variants";
        const btn = (text, title, dir) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "ipc-vstep";
            b.textContent = text;
            b.title = title;
            b.addEventListener("click", (e) => { e.stopPropagation(); this.showVariant(layer, { step: dir }); });
            b.addEventListener("dblclick", (e) => e.stopPropagation());
            return b;
        };
        const count = document.createElement("span");
        count.className = "ipc-vcount";
        count.textContent = `${info.shown}/${info.count}`;
        count.title = info.items.map((it) => `${it.shown ? "▸ " : "  "}${it.index}: ${it.mode || "result"}${it.seed != null ? ` · seed ${it.seed}` : ""}${it.prompt ? ` · ${it.prompt.slice(0, 60)}` : ""}`).join("\n")
            + "\nAlt+, / Alt+. step through the variants. Right-click the row: keep, discard or split";
        box.appendChild(btn("◀", "The variant before (Alt+,)", -1));
        box.appendChild(count);
        box.appendChild(btn("▶", "The next variant (Alt+.)", 1));
        return box;
    }

    /** A history entry's place in its set, or null: { index, count, shown, row } (§6.7). */
    variantOfEntry(h) {
        const l = h && this.layers.find((x) => x.id === h.layerId);
        if (!l || !isMember(l)) return null;
        const members = membersOf(this.layers, l.vset);
        return { index: l.vno, count: members.length, shown: !!l.vshown, layer: l, row: rowOf(this.layers, l) };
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
        // a step while two variants of the set are compared skips A's (B steps through the others, §6.6)
        const to = arg && typeof arg === "object" && !("step" in arg) ? arg
            : Number.isInteger(arg) ? variantAt(this.layers, layer.vset, { k: arg })
                : this.compareStepTarget(layer, arg && arg.step != null ? arg.step : 1);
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
        this.compareFollow(r.from, r.to);   // a Compare of the set: B (or the without / with's layer) follows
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
        const wasActive = this.activeLayerId === r.removed.id;
        this.dropVariantRefs([r.removed]);
        if (wasActive) this.activeLayerId = r.shown ? r.shown.id : null;
        const left = r.shown && isMember(r.shown) ? membersOf(this.layers, r.shown.vset).length : 0;
        this.variantsChanged(`Variant discarded${r.shown ? `; ${r.shown.name} shows ${left ? `variant ${r.shown.vno} of ${left}` : "its last variant, a plain layer now"}` : ""}. Ctrl+Z takes it back.`);
        return true;
    }

    /**
     * A run that was to land as a variant has landed (item 60 V2, §5.4): `layer` is its new result layer (made, with its
     * history entry and undo step, as any result's), `r` the result with `variant` ({ set, of, box, reserve, explicit }
     * from the app's host). The layer joins its target as the shown variant, or stays a layer of its own when the
     * target is gone, locked, no longer a result layer, or the answer landed at another box. The run's reservation is
     * let go of. Answers { landedAs: "variant" | "layer", note, row, index, count }.
     */
    landAsVariant(layer, r) {
        const v = r.variant;
        const res = this._variantReserved || null;
        try {
            let target = null, expected = false;
            if (v.set) { expected = true; target = shownOf(this.layers, v.set); }
            // a plain target that an earlier landing of this click made a set: its row, the variant shown (V6's review)
            if (!target && v.of) { expected = true; const o = this.layers.find((l) => l.id === v.of && l !== layer) || null; target = o ? rowOf(this.layers, o) : null; }
            // the reservation's recorded layer: when it is gone (deleted, or recorded by a run long ago whose prompt never
            // ended), nothing was asked of this run, so it lands as the box's first again, silently, and the next join it
            let stale = false;
            if (!target && v.reserve && res) {
                const id = res.layerOf(v.reserve);
                const l = id ? this.layers.find((x) => x.id === id && x !== layer) : null;
                if (l) { expected = true; target = rowOf(this.layers, l); } else stale = !!id;
            }
            // the first landing of a reservation: a layer of its own, which the next landings of the box join
            if (!expected) {
                if (v.reserve && res) res.record(v.reserve, layer.id, stale);
                return { landedAs: "layer", note: null, row: layer, index: 0, count: 0 };
            }
            let why = null;
            if (!target) why = "the layer it was to be a variant of is gone";
            else if (!canBeMember(target)) why = `${target.name} is no longer a result layer`;
            else if (this.isLocked(target)) why = `${target.name} was locked during the run`;
            else if (!v.explicit && !sameBox([r.x || 0, r.y || 0, r.width || layer.w, r.height || layer.h], v.box)) why = `it landed at another box than ${target.name}`;
            // a transform of the target not applied yet is the user's work: the run does not throw it away (V6's review)
            else if (this.pending && this.pending.layer === target) why = `${target.name} was being transformed`;
            if (why) return { landedAs: "layer", note: `${layer.name} is a new layer: ${why}.`, row: layer, index: 0, count: 0 };
            if (!isMember(target)) {
                target.vset = v.reserve && res && res.layerOf(v.reserve) === target.id ? v.reserve : this.newVariantSetId();
                target.vno = 1;
                target.vshown = true;
            }
            const set = target.vset;
            const members = membersOf(this.layers, set);
            layer.vset = set;
            layer.vno = members.reduce((m, l) => Math.max(m, l.vno || 0), 0) + 1;
            // a new variant starts with the colour match of the one shown before it (§2 item 7)
            if (target.match) layer.match = { ...target.match };
            switchVariant(this.layers, layer);
            layer.visible = true;
            this.compareFollow(target, layer);   // a Compare of the set (or without / with its row) follows the new one (V6's review)
            if (this.maskView && this.maskView.id === target.id) this.maskView = null;
            if (this.layerSel && this.layerSel.has(target.id)) { this.layerSel.delete(target.id); this.layerSel.add(layer.id); }
            this.activeLayerId = layer.id;
            this.normalizeGroups();
            const count = membersOf(this.layers, set).length;
            this.variantsChanged(null);
            return { landedAs: "variant", note: null, row: layer, index: layer.vno, count };
        } finally {
            if (v.reserve && !v.settled && res) { v.settled = true; res.settle(v.reserve); }
        }
    }

    /** A result for a variant's run that did not land (seen before, a file that would not load): its reservation goes. */
    variantLetGo(v) {
        if (v && v.reserve && !v.settled && this._variantReserved) { v.settled = true; this._variantReserved.settle(v.reserve); }
    }

    /** Members that left the stack: the active id, the selection and a mask view let go of them. */
    dropVariantRefs(removed) {
        const ids = new Set(removed.map((l) => l.id));
        if (this.layerSel) for (const id of ids) this.layerSel.delete(id);
        if (this.maskView && ids.has(this.maskView.id)) this.maskView = null;
        if (ids.has(this.activeLayerId)) this.activeLayerId = null;
    }
}

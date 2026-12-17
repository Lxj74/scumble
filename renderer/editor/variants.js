// Variants of a result layer (item 60, docs/PLAN_VARIANTS.md §4): a set is a few ordinary result layers that sit together
// in the stack and show as one row. Pure functions over an array of layer-like objects (index 0 = the bottom of the
// stack, as the editor's `layers`), so plain Node can test them (tools/variants_test.js). Shared with the node build.
//
// On a member: `vset` (the set's id), `vno` (1..n, the order the switch steps in), `vshown: true` on the one shown.

/** The fields a set shares: the shown member's, handed on at a switch (§4.3). The place in the stack goes with them. */
export const SHARED_FIELDS = ["name", "visible", "opacity", "blend", "locked", "alphaLock", "clip", "group"];

const VARIANT_FIELDS = ["vset", "vno", "vshown"];

export function isMember(l) {
    return !!l && typeof l.vset === "string" && l.vset !== "";
}

/** Only a result layer with role none can be a member (rule 5). */
export function canBeMember(l) {
    return !!l && l.kind === "result" && (l.role || "none") === "none";
}

export function isHiddenVariant(l) {
    return isMember(l) && !l.vshown;
}

/** The panel's rows: every layer but a set's hidden members. */
export function rowLayers(layers) {
    return layers.filter((l) => !isHiddenVariant(l));
}

/** A set's members in `vno` order (the stack's order where two share a number). */
export function membersOf(layers, set) {
    const out = [];
    layers.forEach((l, i) => { if (l && l.vset === set) out.push({ l, i }); });
    out.sort((a, b) => (vnoOf(a.l) - vnoOf(b.l)) || (a.i - b.i));
    return out.map((o) => o.l);
}

/** The shown member of a set, or null. */
export function shownOf(layers, set) {
    for (let i = layers.length - 1; i >= 0; i--) if (layers[i] && layers[i].vset === set && layers[i].vshown) return layers[i];
    return null;
}

/** The row a layer belongs to: a hidden member's shown member, else the layer itself. */
export function rowOf(layers, l) {
    if (!isHiddenVariant(l)) return l;
    return shownOf(layers, l.vset) || l;
}

export function stripVariant(l) {
    let changed = false;
    for (const f of VARIANT_FIELDS) if (f in l) { delete l[f]; changed = true; }
    return changed;
}

function vnoOf(l) {
    const n = Number(l.vno);
    return Number.isFinite(n) ? n : 0;
}

function copyShared(from, to) {
    let changed = false;
    for (const f of SHARED_FIELDS) {
        const v = from[f] === undefined ? undefined : from[f];
        if (to[f] !== v) { to[f] = v; changed = true; }
    }
    return changed;
}

/**
 * The set's block together: the shown member where it is, the others directly below it in `vno` order (the lowest at
 * the bottom). Changes the array in place; true when anything moved.
 */
function gather(layers, set) {
    const shown = shownOf(layers, set);
    if (!shown) return false;
    const hidden = membersOf(layers, set).filter((l) => l !== shown);
    const s = layers.indexOf(shown);
    let inPlace = s >= hidden.length;
    for (let k = 0; inPlace && k < hidden.length; k++) if (layers[s - hidden.length + k] !== hidden[k]) inPlace = false;
    if (inPlace) return false;
    const drop = new Set(hidden);
    for (let i = layers.length - 1; i >= 0; i--) if (drop.has(layers[i])) layers.splice(i, 1);
    layers.splice(layers.indexOf(shown), 0, ...hidden);
    return true;
}

/**
 * The six invariants of §4.2, in place, idempotent. True when it changed anything.
 * 1 a set has two or more members; 2 exactly one shown (none: the highest vno; more: the topmost); 3 the others hidden;
 * 4 the block together, every member with the shown one's group and clip; 5 only result layers with role none;
 * 6 vno 1..n without gaps.
 */
export function normalizeVariants(layers) {
    let changed = false;
    const sets = new Map();
    for (const l of layers) {
        if (!l) continue;
        if (!isMember(l)) {
            if (l.vset !== undefined || l.vno !== undefined || l.vshown !== undefined) changed = stripVariant(l) || changed;
            continue;
        }
        if (!canBeMember(l)) { changed = stripVariant(l) || changed; continue; }   // rule 5
        if (!sets.has(l.vset)) sets.set(l.vset, []);
        sets.get(l.vset).push(l);
    }
    for (const [set, list] of sets) {
        if (list.length < 2) { for (const l of list) changed = stripVariant(l) || changed; continue; }   // rule 1
        const members = membersOf(layers, set);
        members.forEach((l, k) => { if (l.vno !== k + 1) { l.vno = k + 1; changed = true; } });   // rule 6
        const flagged = layers.filter((l) => l && l.vset === set && l.vshown);   // bottom first
        const shown = flagged.length ? flagged[flagged.length - 1] : members[members.length - 1];   // rule 2
        for (const l of members) {
            if (l === shown) {
                if (l.vshown !== true) { l.vshown = true; changed = true; }
                continue;
            }
            if ("vshown" in l) { delete l.vshown; changed = true; }
            if (l.visible !== false) { l.visible = false; changed = true; }   // rule 3
            const group = shown.group || null, clip = !!shown.clip;   // rule 4
            if ((l.group || null) !== group) { l.group = group; changed = true; }
            if (!!l.clip !== clip) { l.clip = clip; changed = true; }
            // the row's opacity and blend mode on every member, so a Compare side that draws a hidden one draws it as the
            // row would (V6's review); the switch hands them on as well
            const op = shown.opacity ?? 1, bl = shown.blend || "normal";
            if ((l.opacity ?? 1) !== op) { l.opacity = op; changed = true; }
            if ((l.blend || "normal") !== bl) { l.blend = bl; changed = true; }
        }
        changed = gather(layers, set) || changed;
    }
    return changed;
}

/**
 * Show member `to` of its set instead of the one shown (§6.2): the shared fields handed on, the old one hidden, the new
 * one on top of the block. Returns { from, to } or null when `to` is shown already or no member.
 */
export function switchVariant(layers, to) {
    if (!isMember(to) || to.vshown) return null;
    const from = shownOf(layers, to.vset);
    if (!from) return null;
    copyShared(from, to);
    from.visible = false;
    delete from.vshown;
    to.vshown = true;
    layers.splice(layers.indexOf(to), 1);
    layers.splice(layers.indexOf(from) + 1, 0, to);
    gather(layers, to.vset);
    return { from, to };
}

/** The member `step` places from the shown one (wrapping), or the member with `vno` k. */
export function variantAt(layers, set, { k, step } = {}) {
    const members = membersOf(layers, set);
    if (!members.length) return null;
    if (Number.isInteger(k)) return members.find((l) => l.vno === k) || null;
    const at = members.findIndex((l) => l.vshown);
    const n = members.length;
    return members[(((at < 0 ? n - 1 : at) + (step | 0)) % n + n) % n];
}

/**
 * Join result rows into one set (§6.3): the topmost row's shown layer stays shown, the others go below it in stack
 * order (vno from the bottom), every member takes its shared fields; sets among them join with all their members.
 * `rows` are layers of the array (hidden members are taken as their row). Returns the set id, or a refusal string.
 */
export function joinVariants(layers, rows, setId) {
    const picked = [];
    for (const r of rows) {
        const row = rowOf(layers, r);
        if (row && layers.includes(row) && !picked.includes(row)) picked.push(row);
    }
    if (picked.length < 2) return "Select two or more result layers to join";
    if (!picked.every(canBeMember)) return "Only result layers can be joined as variants";
    const all = [];
    for (const row of picked) {
        if (isMember(row)) all.push(...membersOf(layers, row.vset));
        else all.push(row);
    }
    all.sort((a, b) => layers.indexOf(a) - layers.indexOf(b));
    const top = picked.reduce((a, b) => (layers.indexOf(b) > layers.indexOf(a) ? b : a));
    all.forEach((l, k) => {
        l.vset = setId;
        l.vno = k + 1;
        if (l === top) l.vshown = true;
        else { delete l.vshown; copyShared(top, l); l.visible = false; }
    });
    // the members of the topmost set keep its numbers' order: they were stacked by vno already
    gather(layers, setId);
    return setId;
}

/**
 * Split a set into plain layers where they are (§6.3): the hidden ones stay hidden, so the picture does not change.
 * `nameOf(l)` may name each (the history entry's name); returns the members.
 */
export function splitVariants(layers, set, nameOf) {
    const members = membersOf(layers, set);
    for (const l of members) {
        stripVariant(l);
        const n = nameOf ? nameOf(l) : null;
        if (n) l.name = n;
    }
    return members;
}

/** Keep only the shown member (§6.3): the others leave the array; it becomes a plain layer. Returns the removed ones. */
export function keepVariant(layers, set) {
    const shown = shownOf(layers, set);
    if (!shown) return [];
    const removed = membersOf(layers, set).filter((l) => l !== shown);
    for (const l of removed) layers.splice(layers.indexOf(l), 1);
    stripVariant(shown);
    return removed;
}

/**
 * Discard one member (the shown one by default, §6.3). When it was shown, the next lower vno is shown (the next higher
 * for the first) with the shared fields; a set of one left becomes a plain layer. Returns { removed, shown } or null.
 */
export function discardVariant(layers, set, which) {
    const members = membersOf(layers, set);
    const gone = which || members.find((l) => l.vshown);
    const at = members.indexOf(gone);
    if (at < 0) return null;
    let next = shownOf(layers, set);
    if (gone.vshown) {
        next = members[at > 0 ? at - 1 : 1] || null;
        if (next) {
            copyShared(gone, next);
            next.vshown = true;
            layers.splice(layers.indexOf(next), 1);
            layers.splice(layers.indexOf(gone), 0, next);
        }
    }
    layers.splice(layers.indexOf(gone), 1);
    const left = membersOf(layers, set);
    if (left.length < 2) left.forEach(stripVariant);
    else {
        left.forEach((l, k) => { l.vno = k + 1; });
        gather(layers, set);
    }
    return { removed: gone, shown: next };
}

/** Two boxes [x, y, w, h] equal to within half a pixel (history boxes go through whole-picture maps). */
export function sameBox(a, b) {
    if (!a || !b || a.length !== 4 || b.length !== 4) return false;
    for (let k = 0; k < 4; k++) if (!(Math.abs(Number(a[k]) - Number(b[k])) < 0.5)) return false;
    return true;
}

/**
 * Two selections' bounds [x0, y0, x1, y1] are the same area: they overlap by at least half of the smaller one. Either
 * missing (an entry from before 0.1.65, the node, an entry a straighten moved) counts as the same: the box decides alone.
 * V6's review: a crop grows a small selection to the model's least size and clamps it to the picture, so two blemishes
 * near one corner (or anything on a picture of 512 px) have one crop box; their selections tell them apart.
 */
export function sameArea(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length < 4 || b.length < 4) return true;
    const area = (r) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
    const iw = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), ih = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    const inter = iw > 0 && ih > 0 ? iw * ih : 0;
    const small = Math.min(area(a), area(b));
    return small > 0 ? inter >= small / 2 : true;
}

/**
 * Where a run on `box` lands (§5.2 steps 1, 3, 4). `as`: "variant" / "layer" from the click or the agent, else the
 * document's setting "auto" / "off". Candidates: rows of kind result, role none, not locked, with a history entry of a
 * member (or of the plain layer) whose box is `box`, whose selection is `sel`'s area (`sameArea`) and that has no `xf`. The active row first, else the topmost.
 * Returns { target, set, of, explicit } (target null: a new layer) or { refused }.
 */
export function variantTarget({ layers, history = [], box, sel = null, activeId = null, isLocked = (l) => !!l.locked, as = "auto" }) {
    const none = { target: null, set: null, of: null, explicit: false };
    if (as === "layer" || as === "off") return none;
    const rows = rowLayers(layers);
    const active = (() => {
        const a = layers.find((l) => l && l.id === activeId);
        return a ? rowOf(layers, a) : null;
    })();
    const boxed = new Set();
    for (const h of history) {
        if (!h || h.layerId == null || Array.isArray(h.xf)) continue;
        if (sameBox([h.x, h.y, h.w, h.h], box) && sameArea(h.sel, sel)) boxed.add(h.layerId);
    }
    const holds = (row) => (isMember(row) ? membersOf(layers, row.vset) : [row]).some((l) => boxed.has(l.id));
    const ok = (row) => canBeMember(row) && !isLocked(row) && holds(row);
    let target = active && rows.includes(active) && ok(active) ? active : null;
    if (!target) for (let i = rows.length - 1; i >= 0 && !target; i--) if (ok(rows[i])) target = rows[i];
    let explicit = false;
    if (!target && as === "variant") {
        if (active && canBeMember(active) && !isLocked(active)) { target = active; explicit = true; }
        else return { refused: "Select a result layer to add a variant to" };
    }
    if (!target) return none;
    return { target, set: isMember(target) ? target.vset : null, of: isMember(target) ? null : target.id, explicit };
}

/**
 * The queue's reservation (§5.2 step 5): local runs on one box while one is still out share a set id; the first
 * landing records its layer, the next ones join it. Memory only.
 */
export class VariantReservations {
    constructor() { this.byKey = new Map(); this.byId = new Map(); }

    static keyOf(box, sel = null) {
        const k = box.map((v) => Math.round(Number(v))).join(",");
        return Array.isArray(sel) && sel.length >= 4 ? k + "|" + sel.slice(0, 4).map((v) => Math.round(Number(v))).join(",") : k;
    }

    /** A set id for a run on `box` (and the selection `sel`): the one still out for them, else a new one from `makeId()`. */
    reserve(box, makeId, sel = null) {
        const key = VariantReservations.keyOf(box, sel);
        let r = this.byKey.get(key);
        if (!r) {
            r = { id: makeId(), key, out: 0, layerId: null };
            this.byKey.set(key, r);
            this.byId.set(r.id, r);
        }
        r.out += 1;
        return r.id;
    }

    /** The layer the first landing of `id` made, or null. */
    layerOf(id) { const r = this.byId.get(id); return r ? r.layerId : null; }

    /**
     * The layer a landing of `id` made, which the next landings join. `replace`: the layer recorded before is gone (the
     * user deleted it, or a run that never ended kept the reservation past it: a prompt ComfyUI lost), so this one takes
     * its place.
     */
    record(id, layerId, replace = false) { const r = this.byId.get(id); if (r && (r.layerId == null || replace)) r.layerId = layerId; }

    /** One run of `id` landed, failed or was cancelled: the reservation ends with its last run. */
    settle(id) {
        const r = this.byId.get(id);
        if (!r) return;
        r.out -= 1;
        if (r.out <= 0) { this.byKey.delete(r.key); this.byId.delete(id); }
    }

    get size() { return this.byId.size; }
}

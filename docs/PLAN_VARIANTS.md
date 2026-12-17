# Variants on a result layer, and Compare without / with a layer: the design plan (item 60)

**Status: designed 2026-11-07 against `8689d49` (branch `wasm-kernels`), read-only: nothing built, nothing measured.
Decided and started 2026-12-17 on the branch `variants` (§12: the answers to §10, and the count on Generate).**
Line numbers are from that commit; `renderer/editor/inpaint_canvas.js` and `renderer/editor/host.js` will be split by
item 56 before this is built (see §8), so grep the name before editing. Facts are **read** in the code unless marked
**inferred**; every effort figure is inferred. The user's words (CLAUDE.md item 60, 2026-11-07): "another run on the
same selection lands as a variant of the result layer (`◀ 2/4 ▶` on the layer, each variant with its own edge fit and
colour match) instead of one more layer; and Compare (today `toggleCompare`, two result layers A / B with a divider; `\`
held shows the base) also against the picture under the active layer, for a Realism Pass, relight or a filter layer. A
design plan first (masks, undo, the `.scumble` format, the history, MCP)." The open questions are §10; every one has a
recommendation, and the sessions below are written for the recommendations.

## 0. In one paragraph

A **variant set** is a few ordinary result layers that sit together in the stack and show as **one row** in the Layers
panel: the one shown sits on top of the block, the others lie directly below it, hidden. Each member stays a whole
layer of its own (pixels, file, mask, placement, colour match, history entry), so saving, autosave, undo, the
whole-picture operations (crop, extend, resize, turn, straighten), flat export and memory work exactly as they do for
hidden layers today, and an older Scumble opens such a document as separate result layers with the same picture. A
second Generate on the same area (the same crop box as an existing result layer) lands as a new member of that layer's
set instead of a new row, generated from the picture **under** the layer (the shown variant left out of the crop, of
the colour match and of the edge fit at landing). The row gets `◀ 2/4 ▶`. Compare learns two things: A / B between two
variants of one layer (the rest of the picture as it is), and **without / with** for any layer (the picture without the
active layer on the left, with it on the right), which is what a Realism Pass, a relight or a filter layer needs. Both
ride on one change of the compositor's stack walks (§5.1), made first and on its own.

## 1. What exists today (read at `8689d49`)

**How a result lands.** `InpaintEditor.addResults` (`inpaint_canvas.js:18905`) loads each answer file and calls
`addLayer` with `kind: "result"`, the name `"Result " + (history.length + 1)` and `x, y, w, h` from the answer, then pushes
a history entry `{ key, name, ref, x, y, w, h, layerId, time, prompt, negative, refs, seed, mode, denoise, via }`
(18923). `addLayer` (18785) makes **no undo step** ("no undo step, but a waiting restore of the layer list must not drop
it", 18801) and activates the layer. The answers come from three places: `host.runProvider` (`host.js:2377`, API runs:
the crop in the stitch worker, `finishResultAsync` stitches, `addResults` at 2489), `host.runUpscale` (2593, a selection's
upscale, `addResults` at 2676), and the ComfyUI websocket's `executed` handler (`host.js:6901`, local runs, which spreads
the click's texts kept per prompt id in `ed._sentTexts` into each result, 6903-6909). Each area (`renderer/editor/eacharea.js`,
item 54) runs `editor.generate({ refs, area })` once per area, each result its own layer.

**What a result layer holds.** Its pixels are the stitched patch (`stitch.js` `finishPixels`, 661): the model's answer
resized to the crop box, warped by the edge fit when the crop setting `align` is on (`fitLayerRGBA`, 703, against the
composite of the box), colour matched when `colorMatch` is on (729, against the same region), and the selection's soft
mask baked into its alpha (740). So the edge fit and the stitch-time colour match of today are **in the pixels**. Beside
them a layer has a live colour match `match: { strength, source }` (`addLayer` 18800, drawn by the compositor, saved at
24655), an optional layer mask (`maskPx` / `maskRef` / `maskOff`), and after the fact `matchEdges` (5094) moves the layer
(a whole-pixel fit) or resamples it, baking a live mask in, as one `layerfull` undo step.

**The history panel.** `renderHistory` (20907): one item per entry, newest first; a thumbnail click is `soloResult` (21053:
every result layer hidden but this one), Ctrl / Shift+click sets Compare's A / B (`setCompare`, 4843); the seed and (0.1.48
S4) the prompt are clickable (`reusePrompt`, 20964); an entry whose layer is gone shows *Restore* (`restoreResult`, 21341,
which loads the file again and applies the entry's `orient` / `xf`).

**Compare and the peek.** `toggleCompare` (4856) takes the two newest result layers as A (left) and B (right);
`drawSceneImage` (23815) draws the scene twice, clipped at the divider, with `this.compareShow` set to the side's layer
id. Every walk of the stack reads `compareShow`: `boxReach` (8420), `stackPlan` (8480), `passStores` (9145),
`belowSignature` (15654), `nextIsFilterLayer` (16295), `drawLayersInto` (21863), `sceneSignature` (23763), and in
`host.js` the two `readSig` keys of the Realism Pass and relight (3843, 5045). While `compareShow` is set, **every other
result layer is hidden** and the side's result is drawn even when it is hidden. The peek (`\` held, 3730 / 3162; the view
bar's button, `inpaint_modal.js:198`) draws the base alone and wins over Compare (`drawSceneImage` checks it first).
Esc ends Compare (3131). The Compare button sits in the History section's header (`inpaint_modal.js:1098`).

**Undo.** Steps are snapshots by kind (`snapshotOf`, 14268): `layers` keeps shallow copies of every layer record
(`snapshotLayer`, 14104: the pixels by reference, `match` / `params` / `text` copied), the pixel steps (`layerrect`,
`layerfull`, `mask`, `match`, `transform`) address one layer **by id**. A visibility switch (`setSelectedFlag`, 18868) is no
undo step, nor is a landing. `historyGen` counts changes.

**The document.** `getValue` (24632) writes each layer from a fixed field list, so unknown layer fields are dropped by
the next save; `setValue` (24710) reads pixel layers of any kind with a `ref` (24827-24849). `.scumble` versioning is the
`FEATURES` table in `electron/main/docfile.js` (55): a row with `version` (an older reader opens with a note and asks
before saving over the file, `docfile.js:274`) or `reader` (an older reader refuses). `FORMAT_VERSION` is the largest
`version` (2 today, from `maps`), `READER_VERSION` the largest `reader` (6, from `relight`; `docs/DOCUMENTS.md` §6.2 still
says 5). Every object with a string `filename` anywhere in the state is a ref the file carries (`collectRefs`, 230), and
the Local files clean-up walks the same way (`host.referencedFileKeys`, 5875).

**Whole-picture operations** walk `this.layers` and change each record in place or replace its pixels, with a `canvas`
or `turn` step holding the copies (crop `cropCanvasNow` 5954, resize `resizeImageNow` 6005, extend 13843, turn 5301,
straighten 5599); the history entries' boxes follow through `mapExtras` (5423), and an undo maps them back by the
difference (`restoreGeometry`, 5512).

**The run's crop box before the run.** `stitch.js` `planFrame` (528) / `planBox` (549) give the box an API run will
send (the same geometry as `planCrop`, including the widening to an aspect preset); `editor.cropRect()` (18250) mirrors the
node's crop for a local run. Each area plans each area's box with `planBox` on the area's bounds.

**MCP.** `generate` (`renderer/commands.js:1882`) waits for a new history entry and answers `layer` (its
`layerSummary`, 74); `list_layers` (1979) lists every layer; `findLayer` (157) resolves an id, an exact name, then a unique
part of a name; `compare` (2508) toggles the A / B split only.

**Layered export.** `exportLayerStack` (17765) and `exportLayerSources` (17809) write every pixel layer into a PSD / ORA,
hidden ones as hidden layers. Flat exports draw what is visible.

## 2. What the user gets

1. **Generate on a selection** gives *Result 1*, as today.
2. **Generate again on the same area** (the selection untouched, or the same area selected again: the same crop box)
   lands on *Result 1*'s row as **variant 2 of 2**, shown at once; the row reads `Result 1  ◀ 2/2 ▶`. The run was made
   from the picture under Result 1 (Result 1 left out of the crop), and its edge fit and colour match at landing were
   done against that picture too, so each variant is a fresh try at the same spot, not an edit of the one before. The
   status line: "Result 5 is variant 2 of 2 of Result 1 (◀ ▶ on its row, or , and . with the layer selected)."
3. **◀ / ▶** on the row (and `,` / `.` with the layer active) step through the variants. Each step is one undo step;
   steps in a row on the same layer count as one, so Ctrl+Z after looking through them goes back to the variant shown
   before.
4. **A new layer instead, once:** Shift+click on Generate (Ctrl+Shift+Enter). **For the document:** the Generate
   setting *Same area again*: "a variant of its layer" (default) or "a new layer".
5. **Four quick Generates on a ComfyUI recipe** (they queue) land as one layer with four variants.
6. **Each area again** on the same selection gives each area's layer a variant.
7. **The row's controls are the layer's:** the eye, opacity, blend mode, lock, clipping, group and place in the stack
   hold for all its variants. **The pixels are the variant's:** painting, the layer mask, moving and scaling, *Match
   edges*, the colour match and the history entry belong to the variant shown. A new variant starts with the colour match
   of the one shown before it.
8. **The row's menu:** *Keep this variant* (the others go), *Discard this variant*, *Split into layers* (the picture does
   not change), *Compare variants*. With two or more result rows selected: *Join as variants* (for older documents, or
   results made on different areas).
9. **The history** marks each entry of a variant ("variant 2 of 4", "shown"); a click on its thumbnail shows that
   variant; the prompt and the seed are clickable as before; *Solo* still shows that result alone.
10. **Saving** keeps every variant in the `.scumble` file; a **flat export** is what is shown; **PSD / ORA** get the
    variant shown (§6.4, Q10).
11. **Compare A / B** of a layer with variants compares two of its variants (the variant before and the one shown, or
    the history thumbnails' Ctrl / Shift+click), the rest of the picture as it is; ◀ ▶ while comparing step side B.
12. **Compare without / with** (new): for the active layer of any kind (a filter, relight, the Realism Pass layer, a key,
    a paint or result layer): the picture without that layer on the left, with it on the right, the divider dragged as
    today. Started from the view bar (a button beside the peek) or the layer's menu; Esc ends it; holding `\` still shows
    the base alone.
13. **Agents** see one entry per row in `list_layers`, with the variants listed in it; `set_variant` and `edit_variants`
    are new; `generate` takes `as`; `compare` takes `a`, `b`, `layer` and `split` (§7).

## 3. Three models, and why the members model

**A. Hidden records outside the stack, one layer id.** The layer keeps its id; the hidden variants are records on it
(`layer.variants = [...]`) and a switch puts another record into `this.layers`. The id stays stable (references, plugin
data, MCP), but every place that has to see **all** the pixels a document holds has to learn the hidden records:
`getValue` / `setValue` (a nested field an older reader drops on save: the hidden variants are gone), `syncLayers` (an
edited hidden variant must be uploaded), `heldPixels`, the five whole-picture operations and their `canvas` / `turn`
steps (`turnSnapshot` keys its clones by layer id, 14549, so records sharing an id collide), and every pixel undo step
addressed by id would land on whichever variant is shown when it is undone (a `layerrect` of variant 2 written into
variant 3). A–Z of the Full test tier, for a feature whose risk should be in the UI.

**B. Hidden variants parked as files.** The hidden ones are plain JSON (a ref, a mask ref, a box, `orient` / `xf` like a
history entry), so saving and undo are easy, but a switch becomes an asynchronous decode (and an upload of an edited
variant), the parked boxes need the history entries' geometry mapping (and must not be mapped again on an undo, since the
layer records come back from the step), and Compare between two variants needs one of them decoded into a scratch layer.

**C. Members: each variant is an ordinary hidden layer (chosen).** The pixels, files, undo, geometry, autosave and the
older reader all stay as they are; Compare between two variants is today's `compareShow` with a narrower hiding rule. The
cost moves into the Layers panel and the row operations (§6.3: one row per set, the block moves as one, merge / delete /
duplicate know about it) and into the id of the row, which changes with the variant shown (the row's `activeLayerId`
follows the switch; agents read `list_layers` again, §7). That cost is visible and undoable when wrong, which is what the
Normal tier is for (CLAUDE.md "Working rules"). The Full tier is left for the stack walks (§5.1) and the format row
(§6.5).

## 4. The data model (members)

### 4.1 Fields

On a result layer that is a member of a set (only `kind: "result"`, role `none`):

| Field | Type | What |
|---|---|---|
| `vset` | string | the set's id, `"V" + Date.now().toString(36) + counter` (as layer ids are made) |
| `vno` | integer >= 1 | the variant's number: the order `◀ ▶` steps in, the landing order; renumbered 1..n after one leaves |
| `vshown` | `true` | on the one member the set shows (left out on the others); also while the row's eye is off |

A layer without `vset` is a plain layer. A member's `visible` is its own as today; a hidden member's is always false.

### 4.2 The invariants (`normalizeVariants`, pure)

A new module `renderer/editor/variants.js` (shared with the node build: plain named imports, into `tools/build_node.py`'s
FILES) holds the rules as pure functions over an array of layer-like objects, so plain Node can test them
(`tools/variants_test.js`). The editor runs `normalizeVariants(this.layers)` at the start of `normalizeGroups`
(21980; it already runs in `renderLayers` and `layersRestacked`, and skips while `holdGroups` counts a load), before the
group rules, and it must be idempotent:

1. A set has two or more members; a set of one loses its fields (a plain layer).
2. Exactly one member has `vshown`: none, the one with the highest `vno`; more than one, the topmost keeps it.
3. Every other member has `visible: false`.
4. The members sit together: the shown one where it is, the others directly below it in `vno` order (the lowest at the
   bottom). Each takes the shown one's `group` and `clip`: a clipped shown member must find, through `clipTargetOf`
   (21896, which steps past clipped layers), the layer below the block, not a hidden member; and a layer clipped to the
   block from above finds the shown member, since it is on top.
5. A member that is not `kind: "result"` with role `none` (a reference, a control layer: changed by a command) leaves the
   set (rule 1 then applies to the rest).
6. `vno` runs 1..n without gaps.

Rule 4 is the one that keeps the row operations simple (§6.3): an operation that moves the shown member anywhere, by any
path (a drag, Ctrl+] / Ctrl+[, `moveLayer` to the top, Ctrl+G), leaves the hidden members behind, and the normalization in
the same `renderLayers` call gathers them under it again. Since every such operation pushes its `layers` step before it
moves anything, the repair is inside that step. Normalization never runs in the middle of an operation.

### 4.3 Shared and own

| The set's (the shown member's, handed on at a switch) | Each variant's own |
|---|---|
| `name`, `visible` (the eye), `opacity`, `blend`, `locked`, `alphaLock`, `clip`, `group`, the place in the stack | `px`, `ref`, `dirty`, `exportRef`, `x`, `y`, `w`, `h`, `maskPx` / `maskRef` / `maskOff` / `maskDirty`, `match`, its caches (`_mcache`, `_fcache`, `_masked`, `_mstats...`), its history entry (prompt, negative, refs, seed, mode, denoise, via, time) |

The edge fit of the landing is in each variant's pixels (§1), *Match edges* afterwards changes the variant shown, and the
live colour match is each variant's own (the user's words), copied from the shown variant when a new one lands (Q4). The
layer mask is each variant's (Q5): *Match edges* bakes a live mask into the pixels it resamples (5165), so a mask is tied
to its variant's pixels anyway. Moving or scaling by hand is the variant's (Q6). The history entry's name stays "Result
5"; the member takes the set's name.

### 4.4 Memory

A set of n variants holds what n result layers hold today: each member's tiles (and its display mirror once it was
shown). Nothing new is kept. At 15k a variant of a 3,000 x 3,000 crop is 36 MB of tiles (inferred from 4 bytes per
pixel), so eight are about 290 MB, as eight result layers are today. V6 measures it (§8); if the hidden members' display
mirrors weigh, a switch can let the hidden one's mirror go (`releaseDisplay`, as `releaseDetachedDisplays` does for
pixels the document no longer holds, 14452).

## 5. Landing as a variant

### 5.1 The stack walks: one predicate first (V0)

Today eight places repeat the two lines that decide whether a pass draws a layer (`compareShow`'s hiding, then
`shown(l)`). Both new things in this plan add a condition: the run of a variant leaves the layer it varies out of its
composite (`omit`), and Compare's without / with leaves the active layer out of one side (`compareHide`). CLAUDE.md's trap
("a second walk of the layer stack ... is where this design breaks; keep it next to `drawLayer`'s branches") says to make
it one function before adding to it:

```js
// whether a pass draws this layer; `opts.omit`: a Set of layer ids the pass leaves out (a variant's run)
passShows(l, opts) {
    if (opts && opts.omit && opts.omit.has(l.id)) return false;
    if (this.compareHide && l.id === this.compareHide) return false;
    const cs = this.compareShow;
    if (cs) {
        if (this.compareLocal) { if (l.vset && l.vset === this.compareLocal) return l.id === cs && !!l.px; }   // §6.6
        else if (l.kind === "result" && l.id !== cs) return false;                                        // today's rule
        if (l.id === cs) return !!l.px;                                                                   // shown even when hidden
    }
    return this.shown(l);
}
```

used in `boxReach`, `stackPlan`, `passStores`, `nextIsFilterLayer`, `drawLayersInto` (and whatever else
`grep compareShow` finds then), with `omit` threaded as an option through `drawComposite`, `sampleRegion`,
`holdRunStack` / `holdStack`, `readBox` / `readBoxBytes`, `flattenToCanvas`, `encodeComposite` / `uploadComposite`; and
`compareHide`, `compareLocal` added to the keys that hold `compareShow` today (`sceneSignature`, `belowSignature`, the two
`readSig` in `host.js`). V0 changes no picture: `omit` is never passed and `compareHide` is never set. Full tier (the
compositor): both backends, a mutation round, and a new editor step that composites a box through every path (region
pass, stack plan, bands, the GL view composite) with `omit` of one layer and compares its bytes with the same composite
with that layer hidden.

### 5.2 When a run is a variant: the rule at the click (the app's host)

The decision is made where the run is made, in the app's host (`host.js` `runProvider` and `queueGenerate`'s edit path;
an area's run goes through the same two), not in the shared editor: the node's host would otherwise need a new member
(`tools/build_node.py --check` fails when the editor calls a host member the node's `js/host.js` lacks), and the node's
result path carries no prompt id to tie a landing to its click. The editor gives the host pure helpers
(`variants.js`: `variantTarget`, below) and acts on what the landing carries (§5.4). In the node nothing changes (Q14).

1. **The choice** `as`: from the click (Shift+click / Ctrl+Shift+Enter: "layer"), the MCP `generate as`, else the
   document's setting `genSettings.variants` ("auto" by default, "off"). "layer" (or "off" without an explicit
   "variant"): no target.
2. **The box** the run will land at: an API run `planFrame(editor, nodeParams, cropLimits())` (the same geometry as
   `planCrop`, aspect presets included), an area's `planBox(editor, ..., area.bounds())`; a local run `editor.cropRect()`
   (the node's crop; a local area's `cropRect` of the area's bounds, `cropRect` taking bounds as an argument).
3. **The candidates:** the panel's rows of kind `result`, role `none`, not locked (`isLocked`, a group's lock included),
   with a history entry of a member (or of the plain layer) whose `[x, y, w, h]` equals the box and that has no `xf`. The
   history entries' boxes are the landing crop boxes (`addResults` writes the layer's place at landing, which is the crop
   box), and `mapExtras` keeps them right through every whole-picture operation and its undo. (A box field on the layer
   would be mapped twice on an undo: the step brings the layer record back as it was and `restoreGeometry` maps the
   extras again, §9 trap 8.)
4. **The target:** the active row if it is a candidate, else the topmost candidate; none: a new layer. With `as`
   "variant" and no candidate: the active row if it is a result layer, whatever its box (the agent or the user asked);
   else the run is refused before anything is sent ("Select a result layer to add a variant to").
5. **The queue (local runs):** with no candidate, the click reserves a set id for its box (`ed._variantReserved`, keyed by
   the box, with the count of its runs still out); a later click with the same box while one is out takes the same id.
   The first landing of the id makes a plain layer and records it; the next landings of the id join it (§5.4). The map
   lives only in memory and empties as the runs land, fail or are cancelled (the runs do not survive a restart either).
   API runs need none: one API run per document (`providerPending`).
6. **The omit:** the target's members (the shown one is the only one drawn) go as `omit` into the run's crop: the
   stitch worker path's `holdRunStack({ forRun: true, omit })` and `regionBytes` (`stitch.js:899, 907`), the window
   fallback `prepareCrop`, and a local run's composite upload (`serializeForPrompt` 24986: `uploadComposite({ forRun: true,
   omit })`, which must not reuse or set `uploaded.baseHash`, the cache of the composite with every layer; a slot of its
   own keyed by the omitted ids, dropped whenever `baseHash` is). Q3 asks whether this is what the user wants.
7. **The finish:** `finishResultAsync` reads the box's composite again for the colour match and the edge fit
   (`stitch.js:949`); a variant's read omits the set's members **as they are at the read** (the user may have switched
   or discarded one during the run), so the new variant is matched and fitted against the picture under the layer,
   not against the variant it replaces. A local run's node stitches against the composite it was sent (step 6).
8. **What travels:** `{ set, of, box, reserve }` on the run (the API token; a local run's entry in `ed._sentTexts` for its
   prompt id, which `executed` already spreads into each result, `host.js:6909`), and `addResults` reads it as
   `r.variant`.

### 5.3 What is never a variant

An upscale of the selection (`runUpscale`), the Realism Pass, relight's generative routes, a key, Generate new and a
result restored from the history pass no `variant` and land as they do today (Q20 asks about the Realism Pass and relight
later).

### 5.4 The landing (`addResults` with `r.variant`)

1. **The target again:** the shown member of `set`, else the layer `of` (a plain result layer), else the layer recorded
   for `reserve`. It must still be there, a result layer, role `none`, not locked, and the landed box (`r.x, r.y,
   r.width, r.height`) must equal the click's `box` (unless the target was explicit, §5.2 step 4); else the answer lands as
   a new layer and the status line says why ("Result 6 is a new layer: Result 1 was locked during the run").
2. **The new member:** made by `addLayer` as today (its history entry too), then joined: a plain target gets a set id
   (the reserved one when there is one), `vno` 1 and `vshown`; the new one gets `vset`, `vno` = the largest + 1,
   `vshown`, the set's shared fields (§4.3) and the shown member's `match`, `visible: true`; the member shown before gets
   `visible: false` and loses `vshown`; the new one goes into the stack directly above it (the top of the block).
3. **No undo step**, as a result's landing today (the record a later `layers` step takes includes it; an undo of a step
   from before the landing takes it away, as it takes a result away today: §9 trap 18).
4. **The status line** as in §2.2; `generate` answers `variant: { set, index, count }` (§7).

## 6. The row, the switch, the history, Compare

### 6.1 The row

`renderLayers` (18941) lists rows: a set's hidden members are skipped (a helper `rowLayers()` and `isHiddenVariant(l)`,
which the commands and the plugin API's `layers()` use too). A set's row shows the shown member's thumbnail and name, and
after the name `◀ k/n ▶` (two mini buttons and the count; the count's tooltip lists the variants with their seeds). The
row's context menu (`openLayerMenu`) gets *Keep this variant*, *Discard this variant*, *Split into layers*, *Compare
variants*; with two or more result rows selected, *Join as variants*. The kind select (result / reference) is hidden on a
set's row: a set never becomes a reference (*Split into layers* first, §6.3).

### 6.2 The switch (`showVariant(layer, k | { step })`)

Refused while the layer is locked (it changes the picture, as a delete would), while a stroke is held
(`removePending` / `healPending` / `liquifyPending`) or a pointer gesture is on the layer; a pending transform is
cancelled first (`cancelPending`, as other layer operations do); a mask view of the old member ends. Then, in one
synchronous step:

1. the undo step: `pushUndo({ kind: "layers", label: "Show variant k" })`, unless the top step is a switch of this set and
   nothing happened since (`snap.variantSet === set && this.historyGen === snap.gen`): then nothing is pushed, so a run of
   switches is one step and Ctrl+Z returns to the variant shown before them (Q7). A switch after an undo pushes a new step
   (and clears the redo steps, as every edit does);
2. the shared fields from the old member to the new; the old one `visible: false`, without `vshown`; the new one with it;
   the new one spliced to the old one's index (the top of the block);
3. `activeLayerId` and `layerSel` follow the new id; Compare's B follows when it was the old member (§6.6);
4. `uploaded.baseHash` / `controlHash` dropped, `refsMutated`, `renderLayers`, `renderHistory`, `draw`, `drawThumb`,
   `notifyChanged`; the status line names the variant, its seed and its route (the history entry's `via`).

Keys: `,` and `.` with a set's row active (free in the editor's key handler today, 3700-3810; the plugins' `pluginKey`
and the Boxes tool's keys run first and must be checked in V3; Q8).

### 6.3 The row operations (the block)

What every operation that the Layers panel or a command offers does with a set (each is one `layers` undo step, as it is
today):

| Operation | With a set |
|---|---|
| Delete the row (trash, Delete, `remove_layer`, `removeLayers`) | the whole set; the status says "with its n variants" |
| *Discard this variant* / *Keep this variant* | the shown member, the next lower `vno` shown (the next higher for the first) / every other member |
| *Split into layers* | the fields removed; each member a plain layer where it is (the hidden ones stay hidden: the picture does not change), named by its history entry ("Result 5") where it has one |
| *Join as variants* (2+ result rows) | one set: the topmost shown, the others below it in stack order (`vno` from the bottom), its shared fields for all; sets among them join with all their members |
| Merge down (`mergeDownNow`, 17172) of the set | the shown member into the layer below **the block** (today `this.layers[i - 1]`, 17178, which would be a hidden member), the hidden members dropped; the status says so (Q12) |
| Merge down of the layer above a set | into the shown member (it is on top): the set keeps its other variants |
| Merge selected (`mergeSelected`, 17230) | as merge down: the shown members go in, their hidden members are dropped |
| Flatten (22838) | as today (it keeps control and reference layers only; the hidden members go with the rest) |
| Duplicate (Ctrl+J, `duplicateLayer`, 17130) | the shown member as a plain layer: the spread `{ ...layer }` (17135) must drop `vset`, `vno`, `vshown`, or the copy is a second shown member (Q11) |
| Move: drag (`dropInLayers`), Ctrl+] / Ctrl+[ (`stepLayer`), to top / bottom, Ctrl+G (`groupLayersNow`) | the shown member moves as today and the normalization gathers the block under it (§4.2 rule 4); `stepLayer` downwards must step past the block's own hidden members (22234: the next layer down is a hidden member of its own set, and a swap with it moves nothing) |
| The eye (`setSelectedFlag`), Alt+click solo (`soloLayers`, 17092), *Show all layers* (`showAllLayers`, 16769) | the shown member; `showAllLayers` sets every layer visible (16771) and must skip hidden members; a solo's restore keeps one member visible (17099 sets hidden members false, its restore lists the members that were visible) |
| Lock, alpha lock, opacity, blend, clip (`setLayerClip`) | the shown member; handed on at a switch; the normalization gives `clip` and `group` to all members |
| The role (`setLayerRole`, 4429: reference or a control type) | refused on a set ("Split into layers first") |
| *Match edges*, a mask, a move, the colour match, painting | the shown member (its own) |
| Copy (Ctrl+C) / paste to another tab | the shown member's pixels, as for any layer |
| Ungroup, delete group | as today (`ungroup` changes every member's `group`; `removeGroup`'s `groupLayers` includes the hidden members) |

### 6.4 Export

Flat exports draw what is visible: the shown variant. `exportLayerStack` and `exportLayerSources` (the PSD / ORA writers'
two layer lists) skip hidden members (`isHiddenVariant`), so a PSD gets the row as the user sees it (Q10 asks whether the
others should go along as hidden layers instead). `export_layer` and *Export layer* of a row export the shown member.

### 6.5 The `.scumble` format and the session autosave

`getValue` writes `vset`, `vno` and `vshown` on members (`...(l.vset ? { vset: l.vset, vno: l.vno, ...(l.vshown ? { vshown:
true } : {}) } : {})`), `setValue` reads them on pixel layers (24841) and leaves the repair to `normalizeVariants` once the
load ends (`holdGroups`). Every member is a layer with its own `ref`, so its file is packed as required, kept by the
clean-up, restored by the autosave, all as today; "Save without history" keeps the variants (they are layers).

**Versioning:** a `FEATURES` row `{ id: "variants", since: "<the release>", version: 3, sample: { layers: [{ kind:
"result", vset: "V1", vno: 1, vshown: true }, { kind: "result", vset: "V1", vno: 2, visible: false }] }, test: (d) =>
layersOf(d).some((l) => l && typeof l.vset === "string") }`. `FORMAT_VERSION` becomes 3; `minReader` is not raised: an
older Scumble shows the same picture (the hidden members are hidden layers), opens the file with its note and asks before
saving over it (`docfile.js:274`), and if the user saves anyway the set becomes separate result layers, all pixels kept.
`docs/DOCUMENTS.md` §4.1 (the three fields), §6.2 (the reader is 6, not 5; the note's "what this version does not know is
kept" is not true of layer fields: they become separate layers) and §8 (the row) are updated with it.
`gen.variants` (the setting) needs no row: unknown `gen` keys ride along (`setValue` spreads `gen`, as `gen.boxes`).

### 6.6 Compare

**A / B, variant-aware.** `this.compare` gets a mode: `{ mode: "results", a, b, split }` (today's) or `{ mode: "layer", id,
split }` (below). When both sides are members of one set, `this.compareLocal` is that set's id while a side is drawn, and
`passShows` (§5.1) hides only the set's other members and shows the side's member: the other areas' results stay in the
picture (today's rule hides every other result layer, which is right for two plain results and stays for them and for a
mixed pair). `toggleCompare` with a set's row active compares the variant before the shown one (`vno` - 1, wrapping) with
the shown one; elsewhere as today, over rows (the two newest result rows), not over hidden members. Ctrl / Shift+click
on history thumbnails set A / B by the entries' layer ids as today. While two variants of one set are compared, ◀ ▶ (and
`,` / `.`) switch the shown variant and side B follows it, so A can be held while B steps through the others. The labels
read "A · Result 1, variant 2" / "B · ... variant 4".

**Without / with (new).** `{ mode: "layer", id }`: side A is drawn with `this.compareHide = id` (the layer left out of
every walk, §5.1), side B as it is; the labels read "Without · Relight 1" / "With · Relight 1". For a set's row the shown
member is the layer. The whole picture without that one layer is what each side shows (the layers above it stay), which
is what a filter layer, relight, the Realism Pass layer (it lands under the top run of filters,
`host.js` `realism.topFilterRun`) or a key layer needs (Q15). A reference or control layer is refused ("not part of the
picture"); a hidden layer gets a word ("Relight 1 is hidden: both sides are the same").

**How it fits.** One Compare at a time: starting one mode ends the other, the divider's place is kept, Esc ends either
(3131), the peek (`\` held, the peek button) wins over both while it lasts, as it does over today's Compare. Entry points:
the History header's button stays A / B (variant-aware); a new view-bar button beside the peek, "Compare without / with
the active layer"; the layer menu's *Compare without this layer*; MCP `compare` (§7). A held key for a quick look without
the active layer (the peek's sibling) is Q16.

### 6.7 The history panel

`renderHistory` marks each entry whose layer is a member: "variant k of n", and "shown" on the shown one. A thumbnail
click on a member's entry shows that variant (`showVariant`) instead of `soloResult` (which would set a hidden member
visible beside the shown one); the *Solo* mini button keeps its meaning (that result alone among the result rows: a
switch, then every other result row hidden). *Discard* on a member's entry discards that variant (§6.3). An entry whose
member is gone shows *Restore* as today, which restores it as a plain layer.

## 7. MCP

| Command | Change |
|---|---|
| `list_layers`, `status` | rows only (no hidden members); a set's entry gets `variants: { set, shown: k, count: n, items: [{ id, index, shown, seed, mode, prompt }] }` (the prompt of its history entry, cut to 120 characters); `status.results` counts result rows |
| `findLayer` (every layer argument) | names and parts of names over rows only (members share a name); a hidden member's id is refused with "layer L... is variant 2 of 4 of Result 1 and not shown: set_variant shows it", except in `set_variant`, `edit_variants` and `compare` |
| `generate` | `as`: `"auto"` (the document's setting), `"layer"`, `"variant"` (of the active result layer; refused without one); the answer adds `variant: { set, index, count } \| null` and `landed_as` (`"variant"` or `"layer"`, with the reason in `notes` when an auto variant fell back to a new layer); `each_area` the same per area in `layers` |
| `set_variant` (new) | `{ layer, index?, step? }`: show variant `index` (1-based) or step `+1` / `-1`; answers the shown member's summary and `variant`; one undo step (merged as in §6.2) |
| `edit_variants` (new) | `{ layer, action: "remove" \| "keep" \| "split" \| "join", index?, layers? }`: remove the shown variant or `index`, keep only the shown one, split into layers, join `layers` (two or more result layers) into one set; one undo step each |
| `remove_layer` | a set's row goes with all its variants (the description says so; `edit_variants remove` takes one) |
| `compare` | `{ enabled?, a?, b?, layer?, split? }`: `a` / `b` two result layers or two variants' ids (from `list_layers`' `variants`), `layer` the without / with split for that layer, `split` 0.05-0.95; answers `{ compare, mode, a, b, layer, split, status }` (an agent then takes a `screenshot`) |

The tool count grows by two (118 to 120 at 0.1.52's count; README, `docs/MCP.md`, the `.mcpb` tool count in the gates).
The assistant uses the same server and gets the same words. The plugin API's `layers()` (`renderer/plugins.js:65`) lists
rows too (`docs/PLUGINS.md`).

## 8. Sessions

**When:** item 60 touches `inpaint_canvas.js` widely (the walks, the row, the operations) and `host.js` (the run path).
Item 56 (the user, 2026-11-07) splits "the rest of `inpaint_canvas.js` and `host.js` after the kernel release (K41), as a
block of its own before new features", and items 57-59 are being built in the same file now. So this is built after the
kernel release and the split, on a branch of its own, one session at a time with a commit each, and its anchors are found
again by name then. Q21 (§10) asks whether the user wants it earlier.

| # | Session | Tier | Effort |
|---|---|---|---|
| V0 | **The stack walks' predicate** (§5.1): `passShows` in every walk, `omit` threaded through the composite paths, `compareHide` / `compareLocal` in the keys; no picture changes. A new editor step: a box composited through each path with `omit` equals the composite with the layer hidden, on both backends | Full: `bash tools/run_gates_both.sh v0 --offline lint types pixels composite editor groups clip blendmodes maps relight export layered pxjobs edges`, a mutation round (`tools/mutation_round.py`: the predicate reduced to `shown(l)`, `omit` dropped in one walk, the `compareShow` branch inverted; each kill set must go red) | 0.5-1 day |
| V1 | **The model and the format** (§4, §6.5): `renderer/editor/variants.js` (pure: `normalizeVariants`, `variantTarget`, the switch's reorder, join / split / keep / remove on an array), the editor's methods without UI (`showVariant`, `rowLayers`, `isHiddenVariant`, the operations of §6.3 that are data: join, split, keep, discard), `getValue` / `setValue`, the `FEATURES` row, `docs/DOCUMENTS.md`, `tools/build_node.py` FILES; `tools/variants_test.js` (plain Node: the six invariants, the target rule over layers and history boxes, the switch, the queue's reservation) | Full for the format: `document` and `docux` on both backends with a set saved and opened (members, order, visibility, files, the picture's bytes); an older reader's view (the state with the three fields stripped opens as plain layers with the same picture bytes); a mutation round on `normalizeVariants` and the `getValue` fields; `nodecopy`, `python tools/build_node.py --check` | 1-1.5 days |
| V2 | **Landing as a variant** (§5): the host's rule at the click (API, local, Each area), the queue's reservation, `omit` in the crop and at the finish, `addResults`' join, the setting and its control, Shift+Generate / Ctrl+Shift+Enter, the status line, `generate`'s `as` and answer. A new gate `variants` (`tools/variants_test.py`, the loopback provider, which answers an edit with the crop it was sent, and the stubbed local queue of `tools/areas_test.py`): a second run on the same selection joins as variant 2 and its pixels hold none of variant 1's (variant 1 painted pure red: no red in variant 2's crop, nor pulled in by the colour match); another box or Shift: a new layer; a target locked during the run: a new layer and the word; four queued local runs: one set of four; Each area twice: each area's layer two variants; `as: "variant"` without a result layer refused | Normal, the crop on both backends (`run_gates_both.sh v2 --offline variants`) and on tiles the gates that land results: `areas edges generate editor mcp loras boxes` (adapt any that counted layers after a second run on the same area: with the default "auto" those now join) | 1.5-2 days |
| V3 | **The row and the operations** (§6.1-6.4, §6.7): `◀ k/n ▶`, `,` / `.`, the switch with its merged undo step, the shared fields, the row menu, every operation of the §6.3 table, the history marks and the thumbnail click, the PSD / ORA skip. `variants` gate steps for each row of the table, the keys, the undo merge and its end at an undo; the layered export with a set (the PSD's and the ORA's layer lists) | Normal on tiles (`variants editor groups clip`), `layered export` on both backends with one mutant (the skip removed: the step goes red) | 2 days |
| V4 | **Compare** (§6.6): the two modes, `compareLocal`, the default for a set, B following the switch, the labels, the view-bar button, the layer menu entry, Esc and the peek's precedence, the hold key if Q16 is answered. `variants` gate steps: each side's pixels equal a render with the right layers hidden (A / B of two variants with another area's result in the picture; without / with of a filter layer and of the Realism Pass layer's kind, an `image` layer with `match` underneath) | Normal, both backends for the passes (`run_gates_both.sh v4 --offline variants editor relight`) | 1-1.5 days |
| V5 | **MCP** (§7): rows in `list_layers` / `status` / the plugin API, `findLayer`, `set_variant`, `edit_variants`, `remove_layer`'s words, `generate`'s answer, `compare`'s parameters; `docs/MCP.md`, `docs/PLUGINS.md`, the tool counts | Normal: `mcp commands assistant mcpb` on tiles, `lint types` | 1 day |
| V6 | **Docs, the 15k look, the review:** the manual's sections (*Variants of a result*, and *Compare* rewritten for both modes; no other product named), README's line, `docs/TESTING.md` (the `variants` gate), the CHANGELOG line and CLAUDE.md's gate list by the main loop; at 15k: the memory of a set of eight 3,000 x 3,000 variants and the time of a switch (a frame expected, inferred); a review workflow over V0-V5's diff | Light, and the measurement once | 1 day |

About 7.5-10 days in all (inferred). V3 does not need V2 (*Join as variants* makes sets to build the row on), so V2 and
V3 may swap.

## 9. Traps

1. **The stack walks.** `compareShow` is read in eight places today (§1); a new condition added to some of them shows
   one picture on the screen and sends another to a run. V0 makes it one predicate before anything is added, and its
   gate step checks every path.
2. **The run's composite caches.** A local run's composite is cached by `uploaded.baseHash` (24980): a variant's run
   must neither reuse it nor set it. The two `readSig` keys in `host.js` and `belowSignature` hold `compareShow` and
   must hold `compareHide` / `compareLocal` too.
3. **`{ ...layer }` copies** carry `vset` / `vno` / `vshown`: `duplicateLayer` (17135) would make a second shown member;
   any other spread that makes a new layer from an old one must drop them (grep `...layer,` and `...l,` in V3).
4. **Names are shared** by a set's members: `findLayer` (`commands.js:165`) would find a hidden member by name first;
   names resolve over rows only.
5. **Neighbours.** `this.layers[i - 1]` (merge down's target), `stepLayer`'s swap and `clipTargetOf`'s walk see hidden
   members. Keeping the shown member on top of its block makes everything above the block right by itself; the block's
   own operations step past its hidden members (§6.3).
6. **The normalization** runs inside `normalizeGroups`, after `holdGroups` (a load adds layers one by one, 24772), is
   idempotent, and only repairs what an operation left behind inside that operation's own undo step; it never runs in
   the middle of one.
7. **An edit of a hidden variant** (a stroke undone after a switch) changes nothing visible: the switch is an undo step
   (§6.2), so Ctrl+Z first shows the variant the edit was made on. Merged switches must stop merging at any other step,
   an undo or a redo (`historyGen`).
8. **The box to match on** is the history entry's (mapped forward by `mapExtras`, and back on an undo by
   `restoreGeometry`'s difference), never a box stored on the layer, which an undo would bring back and `mapExtras` would
   then map a second time.
9. **The predicted box must be the landed box.** `planFrame` mirrors the API run's `planCrop`, `cropRect` the node's crop;
   a landing whose box differs from the click's lands as a new layer (never a variant at another place). V2's gate runs
   both routes and an aspect-preset widening (a FLUX 3 style recipe on the loopback) to see they agree.
10. **The node** gets the shared editor code (the row, the walks, `variants.js`) in its next build but never makes a set:
    no host member is added, the decision is the app's host's (§5.2). `build_node.py --check` stays green only so.
11. **Each area's gate** (`tools/areas_test.py`) and any gate that generates twice on the same area and counts layers
    changes its count with the default "auto"; V2 adapts the counts or sets the document's setting to "off" in the steps
    that test something else.
12. **Compare's hiding rule.** Today's "every other result hidden" would hide the other areas' results while two variants
    are compared; the set-local rule is for two members of one set only, today's for everything else.
13. **The thumbnail click** (`soloResult`) sets a result visible: on a hidden member it would show two members; for
    members it is the switch.
14. **`showAllLayers`** sets every layer visible (16771); it skips hidden members. Any other bulk visibility write
    (grep `.visible =` in V3: `inpaint_canvas.js` 16771, 17099, 21056; `host.js` 4711, 5067-5092, 5349; `commands.js`
    2004) is checked against invariant 3.
15. **`toggleCompare`** picks the two newest result layers from `this.layers` (4864), which would be two hidden members
    with one name; it picks over rows, or over the set's members with their variant numbers in the labels.
16. **The format note.** An older Scumble's note says unknown things are kept; layer fields are not (they become separate
    layers). The ask before saving over the file is what protects the file; `docs/DOCUMENTS.md` says it plainly.
17. **Memory at 15k** is that of n result layers (§4.4), not more; but a set makes many variants easy to collect, so V6
    measures eight, and a cap is Q18.
18. **A landing is no undo step today**, for results and variants alike: an undo of a `layers` step from before the
    landing takes the result (or the variant) away again, with its file kept in the history. This plan does not change
    that; Q19 asks whether a landing should become an undo step of its own. (Since 2026-11-16 a result's landing is one,
    a `layers` step pushed by `addResults` as it lands: docs/BUGS.md. V1 should make a variant's landing one the same way.)
19. **Keys.** `,` and `.` are free in the editor's handler today; `host.pluginKey` (3735) and the Boxes tool's keys run
    first: V3 checks the built-in plugins.
20. **A switch while a run of the same set is out** is fine: the run's omit is resolved again at the finish (§5.2 step 7),
    and its landing joins the set whichever member is shown then.

## 10. Open questions for the user, each with a recommendation

1. **When does a run become a variant?** Recommended: when its crop box is the box of an existing result layer
   (the active one first, else the topmost), whatever made the selection; not only while that layer is active, and not
   only on an explicit choice.
2. **On by default?** Recommended: yes ("a variant of its layer"), as the item is worded; a per-document setting and
   Shift+Generate (Ctrl+Shift+Enter) for a new layer once.
3. **Does a variant's run see the variant shown before it?** Recommended: no: it is made from the picture under the
   layer, so every variant is a fresh try at the same spot, and the colour match and the edge fit at landing compare with
   that picture. A refinement on top of a result is then Shift+Generate (a new layer).
4. **The colour match of a new variant:** copied from the variant shown (recommended; each its own afterwards), or off?
5. **The layer mask:** each variant its own (recommended: *Match edges* bakes it into the pixels anyway), or one mask for
   the whole layer?
6. **Moving or scaling the layer by hand:** the variant shown only (recommended, as the edge fit is each variant's), or
   all variants together?
7. **Is a switch an undo step?** Recommended: yes, switches in a row on one layer as one step, so Ctrl+Z shows the variant
   an edit was made on before it undoes the edit. (The eye is no undo step today.)
8. **Keys:** `,` and `.` for the previous and next variant?
9. **The history thumbnail of a variant:** a click shows that variant (recommended), the *Solo* button keeps solo?
10. **PSD / ORA:** the variant shown only (recommended, as the item says), or the others as hidden layers too?
11. **Duplicate (Ctrl+J) of a layer with variants:** the shown variant as a plain layer (recommended), or the whole set?
12. **Merge down / merge selected / flatten:** the shown variant goes in and the others are dropped (recommended,
    undoable, said in the status line), or refused while a layer has variants?
13. **Queued runs on your ComfyUI** (several Generates before the first lands): one layer with all of them as variants
    (recommended)?
14. **The ComfyUI node:** variants there too later (its result path needs the click carried through to the landing, and
    a new host member), or the app only (recommended for now)?
15. **Without / with:** the whole picture without the layer (recommended), or only the layers below it?
16. **A held key for a quick look without the active layer** (the peek's sibling; Shift with the peek key where the
    keyboard layout allows), or the button and the menu only?
17. **A `◀ ▶` on the canvas** beside the layer (a small floating control while it is active), or the row only for now
    (recommended: the row, the keys and the history)?
18. **A cap on variants per layer** (memory at 15k: each is a layer)? Recommended: none, a word in the status line past
    eight.
19. **Should a landing become an undo step** (results and variants: Ctrl+Z takes the last result back)? Today it is none;
    recommended as a separate small item, not inside this one.
20. **Reruns of the Realism Pass, relight's generative routes and a key as variants** of their layer, later?
21. **Timing:** after the kernel release and item 56's split (recommended, CLAUDE.md's rule for `inpaint_canvas.js`), or
    earlier on a branch of its own?

## 11. A research note (plan only; not for the manual, the README, posts or the CHANGELOG)

From memory, not checked for this plan: Photoshop's Generative Fill keeps the variations of each generation on its
generative layer and shows them as thumbnails in the Properties panel, where one is picked (arrows step through them),
and a new generation on the layer adds more; the layer's mask is the selection's and is shared by its variations. Krita's
AI plugin keeps a strip of results per generation and applies one into a layer. Scumble's design differs where its own
pieces decide: each variant keeps its own edge fit, colour match and mask, the history panel already lists every run, and
Compare puts two variants (or a layer and the picture without it) side by side.

## 12. Decided (the user, 2026-12-17) and the count on Generate

The user asked (2026-12-17) for "mehrere inpaints rendern und dann das beste auswählen ... eine ebene kann mehrere
seitliche ergebnisse haben wenn batch aktiv ist", was shown this plan with its §10 recommendations and the count below,
and answered "ok, dann lass uns das noch bauen und dann machen wir nen release". So:

- **Q1-Q20: the recommendations, as written in §10**, with one change: **Q8, the keys, are Alt+, and Alt+.**, not `,` /
  `.`, because item 83 (`docs/PLAN_SHORTCUTS.md` §5.2, decided 2026-12-08) gave `,` / `.` to the brush size. Alt (not
  AltGr, which arrives as Ctrl+Alt) with the comma and the period is free in the editor's key handler; V3 checks the
  plugin keys and, on the Mac build, `inpaint_platform.js`.
- **Q16** has no recommendation in §10; decided unattended at V4 (2026-12-17, the user asleep): **no held key**, the
  view bar's button and the layer menu only (§13 V4).
- **Q21: now**, on the branch `variants` (item 56's split is done, so the anchors of §1 are found again by name; the line
  numbers above are stale). The branch merges into `main` before the next release, which carries it.
- **New: the count (C).** A field *Count* (1-8, default 1) beside Generate, held per document in `genSettings.count`
  (rides in `gen` like `gen.boxes`, no format row). One click with a count of n makes n runs on the same area, and all
  of them land as variants of one layer (the first landing makes the set when there is no target yet, through the
  reservation of §5.2 step 5, which then serves API runs too):
  - **API recipes:** the n runs go one after another inside the click (one API run per document stays the rule,
    `providerPending`); each gets its own seed where the recipe has one (the recipe's seed row, else the provider's
    random); the status line counts "run 2 of 4"; the cost line, where a recipe shows one, says "x n"; Cancel stops the
    run in flight and the ones not sent.
  - **Recipes on the user's ComfyUI:** n prompts queued at once, each with its own seed (the seed row randomized per
    prompt, as a repeated click does), all with the same reservation.
  - **Each area:** n variants per area.
  - **Not for:** Generate new, the upscale of a selection, the Realism Pass, relight, a key (§5.3): the count applies to
    Generate on a selection only, and the field is hidden or ignored there.
  - **With *Same area again* set to "a new layer"** (or Shift+Generate), a count of n gives n plain layers, as n clicks
    would.
  - **MCP:** `generate` takes `count` (1-8); its answer lists the landed members (`variants: [{ id, index, seed }]`).
  - **Session C** comes after V2 (it needs the landing): about 0.5-1 day (inferred), Normal tier, steps in the
    `variants` gate (an API count of 3 on the loopback provider: one set of three, three seeds sent; a local count of 3
    on the stubbed queue: one set of three; Cancel after the first: one plain layer and no more requests).

## 13. As built

**V0, 2026-12-17 (branch `variants`).** `passShows(l, opts)` in `inpaint_ed_composite.js` (beside `shown`) is the one rule
of the five walks that repeated the two `compareShow` lines: `drawLayersInto`, `boxReach`, `stackPlan`, `passStores`
(`inpaint_ed_stack.js`) and `nextIsFilterLayer` (`inpaint_ed_filters.js`); `drawComposite`'s filter check asks it too.
`omit` is **an array of layer ids** (JSON-safe: `compositeCanvas` keys on `JSON.stringify(opts)`, where a Set would read
`{}`). A walk with `omit` holds it in `this._omit` for its synchronous run (restored in its `finally`), so the nested
passes under it (a filter's input, `belowColourStats`, `pictureStats`, `sampledMatchStats`: they call `sampleRegion`
with only `{ forRun, upTo }`) leave the same layers out without threading. **Caches:** every cache stamped with
`compositeVersion` that a walk can fill (`compositeCanvas`' `flatCache`, `filteredCanvas`' `_fcache*`,
`_bcstats*`, `_picStats*`, `_mcache*`, `_mstats`, `_mstatsSample*`) is stamped with `cacheVersion()` instead:
`compositeVersion`, plus `":" + ids` while a pass leaves layers out, so a pass without a layer never takes an entry of
the picture with it nor leaves one behind (the relabels in `bumpComposite` and the match's strength tick only move
numeric stamps, so the omit entries just age out). `holdStack(plan, { omit })` stamps the stack's colour-match statistics
with `cacheVersion(omit)`. `omit` reaches `boxReach`, `stackPlan`, `passStores`, `holdStack`, `holdRunStack`,
`readBoxBytes`, `readBox`, `stackSource`, `bandPlan` / `bandSource` (their `o` kept it out before) and, through opts,
`flattenToCanvas`, `compositeCanvas`, `sampleRegion`, `encodeComposite`, `uploadComposite`. `belowSignature` holds
`_omit`, `compareHide`, `compareLocal` and a member's `vset:vshown`; `sceneSignature` and the two `readSig` in
`host_pictures.js` / `host_relight.js` hold `compareHide`, `compareLocal`. `glCompositeUsable` refuses while
`compareHide` or an omit is on. Not touched: `snapTargets` (`inpaint_ed_geometry.js`, its own compare rule; V4), the
local run's `uploaded.baseHash` slot (V2, §9 trap 2), `compareHide` / `compareLocal` are never set outside the test.
The editor step `a_pass_without_a_layer_equals_the_picture_with_it_hidden`: a base, the omitted layer, a colour-matched
layer over it and a blur filter; on `readBoxBytes` (tiles: the stack program; canvas: the flatten), `flattenToCanvas`,
`compositeCanvas`, a sampled `sampleRegion` at 0.5, and on tiles `readBox` and `encodeComposite`: the pass without the
layer equals the picture with it hidden byte for byte, and the picture with it read again is unchanged (no cache taken
over); then Compare's side against the picture with that result alone, and `compareLocal`'s rule. Mutation round, seven
mutants, each against a fresh instance, all killed by the step: the omit line, `cacheVersion` plain, `stackPlan`'s omit,
`holdStack`'s stamp, the walk's `_omit` not held, the compare branch inverted, `compareLocal` ignored.
`build_node.py --check`: only the known stale px files (the node is behind; no host member added).
**V1, 2026-12-17 (branch `variants`).** `renderer/editor/variants.js` (pure, in `build_node.py` FILES):
`normalizeVariants` (the six rules of §4.2 in the order 5, 1, 6, 2, 3 / 4, idempotent; `gather` puts the hidden members
directly under the shown one in `vno` order), `switchVariant` (the shared fields of §4.3 handed on, the new one on top of
the block), `variantAt` (`k` or `step`, wrapping), `joinVariants`, `splitVariants` (`nameOf` names the hidden ones by
their history entry), `keepVariant`, `discardVariant` (the next lower shown, the next higher for the first; a set of one
left becomes plain), `variantTarget` (§5.2 steps 1, 3, 4: boxes equal within half a pixel, entries with `xf` skipped, a
hidden member's entry finds its row, `as` "variant" without a candidate takes the active result layer or refuses),
`VariantReservations` (§5.2 step 5: `reserve` / `record` / `layerOf` / `settle`). The editor part
`inpaint_ed_variants.js` `VariantsPart` (installed last): `rowLayers`, `isHiddenVariant`, `variantRow`, `variantMembers`,
`variantInfo` (the §7 shape: `set`, `shown`, `count`, `items` with seed, mode, prompt), `newVariantSetId`, `variantBusy`
(locked, a stroke held, a gesture), `showVariant` (one `layers` step per run of switches: the step carries
`variantSet` / `variantGen`, merged while it is the top step and `historyGen` has not moved; an undo pops it, a redo's
`pushOther` carries no mark), `joinAsVariants`, `splitVariants`, `keepVariant`, `discardVariant`, each one `layers` step.
`normalizeGroups` runs `normalizeVariants` first (so members take the shown one's group before the group rules).
`duplicateLayer` drops the three fields on the copy (taken from V3: a copy would have been a second shown member).
**Format:** `getValue` writes `vset`, `vno`, `vshown`; `setValue` reads them on pixel layers; `FEATURES` row `variants`
(since 0.1.65, `version` 3, no `minReader`), so `FORMAT_VERSION` is 3; `docs/DOCUMENTS.md` §4.1, §6.2 (the reader is 7,
the note's "kept" is not true of layer fields), §8. **Tests:** `tools/variants_test.js` (56 checks; gate `variants`;
`VARIANTS_MODULE` points it at a mutated copy), 13 mutants of the pure rules all killed; the `document` gate's step
`a_variant_set_round_trips` (a set of three with variant 2 shown under a plain layer: saved, closed, opened, the state,
order, members, pixels and flatten equal; header version 3 with minReader 1; the fields stripped open as plain layers with
one result shown and the same picture; a damaged set loads repaired), five format mutants all killed (getValue's fields,
its `vshown`, setValue's read, the FEATURES row, `normalizeGroups` without the sets). Gates `lint types variants document
docux groups editor` green on both backends. `nodecopy` fails on the user's live node folder (`f7f278f`, the 0.1.57
editor: its `js/host.js` lacks `vlmLoaded`, which the editor reads since 0.1.59; not V1's); the same build and
`node_test` against a copy of `dist/node_ming` (`029744d`) pass, 68 host members, no member added.
Not built in V1 (V3): the row in `renderLayers`, the operations of §6.3 beyond the four data ones (merge, stepLayer,
solo, showAllLayers, setLayerRole), the keys. 
**V2, 2026-12-17 (branch `variants`).** The rule at the click lives in the app's host only: `renderer/editor/host_variants.js`
`HostVariantsPart` (spread last into `host`; no member the editor calls, so the node's host needs nothing):
`variantBox` (the run's crop planned its way: `planFrame` with `cropLimits()`, which are null for a local recipe and so
give the node's box; an area's `planBox` of its `bounds()`, a local area's own `crop`; the whole picture without a
selection), `variantPlan` (§5.2 steps 1, 3-5: the click's or the agent's `as`, else `genSettings.variants` "auto" / "off";
`variantTarget`; with a target `{ set, of, box, explicit, omit }` (`omit` the target's members), without one a set id
reserved for the box in `editor._variantReserved` (`VariantReservations`), whose first landed layer, once there, is
omitted by the later runs too; a refusal for `as` "variant" without a result layer), `variantOmitNow` (the members as
they are at the finish's read) and `variantSettle`. **API runs:** `runProvider` plans before its token (a refusal sends
nothing), passes `omit` to `prepareCropAsync` (`holdRunStack`, `regionBytes`, the window fallback's `regionOf` /
`flattenToCanvas`) and a function to `finishResultAsync`'s new seventh argument (the colour match's region, the window's
`finishResult` too; `omitList` in `stitch.js` takes an array or a function), puts `variant` on the result, and settles the
reservation when the run fails or its tab closed. **Local runs:** `queueGenerate` is a wrapper over `queueGenerateRun`
that settles on a throw or a run without a prompt id; the plan is made just before the uploads (`sopts.omit`), never for
an upscale, the pass or Generate new (§5.3); `serializeForPrompt` with `omit` uploads the composite without those layers
outside the upload cache (`uploaded.baseHash` stays the picture with every layer; no cache slot of its own, so each such
run encodes once, §9 trap 2 kept by not caching), the base file itself when nothing else is shown; `variant` rides in
`ed._sentTexts`, and `host.js` `localRunEnded` settles a prompt that ended with its sent texts still kept (no result came).
**The landing:** `addResults` keeps its own undo step per result (0.1.57's Q19, not §5.4 step 3's "no step") and calls
`landAsVariant` (`inpaint_ed_variants.js`): the target is the set's shown member, else the plain layer `of`, else the
reservation's recorded layer; gone, not a result with role none, locked, or (not explicit) a landed box other than the
click's: a layer of its own and `${layer} is a new layer: ...` after the status line; else the new layer joins (a plain
target gets the reserved id or a new one, `vno` 1), `vno` = largest + 1, the shown one's `match` copied, `switchVariant`
hands on the shared fields and places it on top of the block, `visible` true, active. The first landing of a reservation
records its layer; every landing settles. A variant skips `layerLanded` (Florence-2's naming: the row was named at its
first result). `lastLanding` holds `{ layerId, landedAs, note, set, index, count }`. Status: "Result 5 is variant 2 of 2
of Result 1 (...)". **UI:** *Same area again* ("a variant of its layer" / "a new layer") under Highres fix
(`buildGenerateExtras`, `editor._variantsSelect`, synced in `syncGenControls`; held in `genSettings.variants`, which rides
in `gen`, no format row); Shift+click on Generate and Ctrl+Shift+Enter (both key paths) pass `as: "layer"`;
`editor.generate(opts.as)` passes it on. **MCP:** `generate` takes `as` (auto / layer / variant) and answers `landed_as`,
`variant: { set, index, count } | null`, the fallback's reason in `notes`. Not built: `each_area`'s per-area `variant` in
`layers` (V5), the keys' hint in the status line (V3). **Tests:** `tools/variants_test.py` (the gate `variants` runs it
after `variants_test.js`): the second run joins as variant 2 with none of variant 1's red (the colour match on), one undo
takes the landing back and a redo brings it, a third run with variant 1 (red) shown and the colour match off has none in
its crop; `as` "layer", another box and the setting "a new layer" make layers; `as` "variant" without a result layer is
refused with nothing sent; a target locked during a slow run gets a layer and the word; four queued local runs land as one
set of four with no reservation left, a fifth run sends the same picture (the same hashed file) as the first, one `as`
"layer" sends the set's shown variant; a failed local run lets go of its reservation; Each area twice gives each of three
areas two variants. Mutation round, eight mutants, each against a fresh instance (`v2m_*`), all killed: the crop's omit,
the finish's omit, the local upload's omit, the lock check, the end's settle, the join, the reservation's record, an area's
box. Gates: `variants` green on both backends (`v2`); on tiles `areas edges generate mcp loras boxes lint types` (`v2t`) and `editor` (`v2e2`, after its step `one_ctrl_z_takes_a_landed_result_back` ran its second generate on the same box `as` "layer": with the default it joined as a variant and its step's label is the history entry's name, not the row's). Not run: the canvas backend's `editor`, the exe.
**C, 2026-12-17 (branch `variants`), the count.** In the app's host only (`host_variants.js`): `countOf` (1-8),
`countApplies` (not an upscaler, the pass, a text-to-image graph), `runCount` (`opts.count`, else `genSettings.count`,
which rides in `gen`: no format row, no `GEN_DEFAULTS` field, an absent or bad value reads 1; Generate new's fresh canvas,
`_newBoxes`, makes one), `generateCount`. `host.queueGenerate` is now the count's door: a count of 1 goes to
`queueGenerateOne` (V2's body, renamed). **Decided unattended:** (1) the seeds: run 1 takes the seed field's (rolled as
the click always rolls it), then a random one per run while *random* is on, else seed + 1, + 2 ... (a fixed seed would
make n equal results; this way a set can be made again); (2) **API runs need no reservation**: they go one after another,
each landed before the next is sent, so run 2's rule at the click finds run 1's layer on the box as its target (the
reservation stays for the local runs out at once, as V2 built it); (3) the runs stop before run k when Cancel came
(`cancelRuns` sets `editor._countRun.cancelled`; the run in flight is cancelled as always), the tab closed, the recipe
changed, or **the area's box changed** (`variantBox` compared, so a selection changed during an API run does not send the
rest elsewhere); a failure or refusal of run 1 throws as a single run's; after it, the landed runs stay and the status line
says "1 of 3 runs landed; Cancel came, so the other 2 were not sent"; (4) **no cost line**: no recipe shows one beside
Generate (the field's tooltip says an API provider charges each run; Each area's question counts areas × count runs); (5)
`extend_canvas generate` and Generate new go with one run; the Canvas tool's *Generate the new border* is "as the Generate
button starts it" and takes the field's count; (6) the MCP `generate`'s `count` defaults to 1 and does not read the
field (an agent gets what it asked). Status: "Run 2 of 4: Sending crop ..." for an API run (`runProvider`'s
`opts.countRun`); "Queued 4 runs on the same area (seeds ...)" for local ones. `editor.lastCount` `{ asked, sent,
stopped, error, seeds, promptIds }`. **Each area:** `runEachArea`'s `count` reaches each area's `generate`; on the user's
ComfyUI an area's n prompts are queued at once and the area waits for the last one (`area.promptId`). **UI:** a field
`× [n]` after Generate in the top bar (`buildCountField`, from `editorBuilt`; `.ipc-count` in `shell.css`), hidden while
the recipe takes no count (`syncCountField` in `setRecipe`; the editor's `syncGenControls` calls `editor._countSync`, so
no host member is added for the node). **MCP:** `generate` `count` (1-8), each_area per area; answers `variants: [{ id,
index (vno, null for a layer of its own), seed }]` (always, one entry for a count of 1) and `count: { asked, sent, landed,
stopped }`; a local count is waited for until all sent runs landed. **Tests** (`tools/variants_test.py`, gate `variants`):
`api_count_of_three_one_set` (seeds 1000, 1001, 1002 sent and answered, one set of three with indexes 1-3, "Run 2 of 3"
said, no reservation left; random on and as "layer" count 2: two plain layers, two seeds), `local_count_of_three_one_set`
(the field set to 3 and a plain click: three prompts, three seeds in the states, one set of three, the field hidden for an
upscaler), `cancel_after_the_first` (slow loopback, count 3, cancel_run while run 2 is out: one plain layer, two runs
entered, none after, the document free).
**V3, 2026-12-17 (branch `variants`), the row and its operations.** **The row** (`renderLayers`): a set's hidden members
are no rows; the shown member's row carries `◀ k/n ▶` after its name (`VariantsPart.buildVariantControl`, `.ipc-variants`
in `inpaint_style.js`; the count's tooltip lists each variant's number, mode, seed and prompt start, and names the keys),
no kind switch and no Role select (a set never becomes a reference). `selectedLayers` and the Shift range of
`clickLayerRow` take rows only. **The keys** Alt+, / Alt+. (`stepVariant`, the previous / next of the active row) in
`onKey` by `e.code` (`Comma` / `Period`, as Alt+J: Option+, types a character on a Mac), not with Ctrl (Windows' AltGr is
Ctrl+Alt) nor Shift, before the line where Alt keys leave the handler, so the plugins' keys (single keys, never Alt) and
the Boxes tool never see them; `installShortcutTitles` writes Option in the titles on a Mac. **The switch** is V1's
`showVariant` (the merged step, ended by an undo, a redo or any other step: tested). **The operations of §6.3:**
delete (`removeLayer`, `removeLayers`: a row takes its members, `withVariantMembers`; a hidden member's id in
`removeLayers`' list is ignored; the words "deleted with its 3 variants" / "with 2 hidden variants"); merge down of a
set's row into the layer under the block (`variantSpan`), into the base when the block is at the bottom, its hidden
members dropped and said; merge down of the layer above a set goes into the shown member and the set keeps its others;
merge selected drops the rows' hidden members (`hiddenMembersOf`) and says how many; duplicate as V1 made it; the moves:
`stepLayer` moves a set's block as one and steps past another set's block whole (both ways), `dropInLayers` drags the
block and a drop below a set's row lands under its whole block (no step that the normalization would undo),
`groupLayersNow` takes a row's members with it (a group of every layer of a group stays "whole"), to top / bottom by the
normalization; the eye and lock of the row; `showAllLayers` skips hidden members; `unsolo` gives a set's shown member
the eye when any of its members was visible before the solo (a switch during the solo hands the eye to a member that
was hidden then); `setLayerClip`'s bottom check counts the block; `setLayerRole` refuses a set ("Split into layers
first") and answers false. **The menu** of a set's row: *Keep this variant*, *Discard this variant*, *Split into layers*;
two or more result rows (role none) selected: *Join n layers as variants*. *Compare variants* is V4's. **The history
panel:** a member's entry reads "variant k of n" (", shown" on the shown one; `ipc-hvmark`), its thumbnail click shows that
variant (`showHistoryVariant`; the active row follows), *Solo* on a hidden member switches first and then hides the other
result rows (no hidden member made visible), *Discard* on a member's entry discards that variant
(`discardVariant(row, member)`); a discarded one shows Restore as before (a plain layer). **Export:** `exportLayerStack`
and `exportLayerSources` skip hidden members (not counted as skipped), so a PSD or ORA holds the row once, the variant
shown, where it shows. The landing's status line adds "Alt+, / Alt+. step through them." (V2 left that hint to V3).
**Decided unattended:** the keys by the physical key; a hidden member's id given to `removeLayers` is ignored rather
than taking its set (V5 refuses hidden ids by name); *Compare variants* left to V4 with the rest of Compare; flatten,
copy / paste, ungroup and *Match edges* need no change (they work on rows or on everything, as §6.3 says) and got no step
of their own. **Tests:** `tools/variants_row_test.py` (the gate `variants` runs it third): `one_row_with_k_of_n`,
`switch_keys_and_merged_undo` (◀ on the row, Alt+, / Alt+. with the wrap, five switches one step, the shared fields,
Ctrl+Alt+. and a plain layer do nothing, the undo back to variant 3, a switch after an undo, after a redo, after another
step each a new step, locked refused), `delete_menu_and_duplicate`, `merge_down_and_selected` (the pixels that went in),
`moves_and_groups` (the stack order after each move), `eye_solo_lock_clip_role`, `history_marks_click_and_discard`,
`layered_export_shows_the_row` (PSD from the band writer and the canvas writers, ORA, read back with `readPsd` /
`readOra`: Background, Under, the set once, its pixels the shown variant's green). Mutant: both export skips removed,
against fresh instances on both backends (`v3mut`): the step went red on each ("Background|Under|R3|R3|The set").
**V4, 2026-12-17 (branch `variants`), Compare.** **The state** (`inpaint_ed_view.js`, the Compare block): `this.compare`
is `{ mode: "results", a, b, split }` or `{ mode: "layer", id, split }`; `compareOn()` says whether one is drawn (two
sides, or a layer). `compareSide(side)` is the one place a side's pass fields come from (`{ show, hide, local }`: results
draw the side's layer and hide every other result, or with both sides members of one set, `local`, only the set's other
members; layer mode leaves `id` out of side A), and `withCompareSide(side, fn)` sets `compareShow` / `compareHide` /
`compareLocal` for one synchronous pass, bumps the composite version before and after (`uploaded.baseHash = null`, as the
old two passes did: each side's caches are its own, the colour-match statistics of a layer above the compared one
included) and puts the fields back. `drawSceneImage` draws each side through it. **Entry points:** the History header's
button (`toggleCompare`: ends a results Compare, else starts one, ending a without / with; with a set's row active
`compareVariants`, the variant before the shown one, `vno` - 1 wrapping, as A and the shown one as B; else the two newest
result **rows**); history thumbnails' Ctrl / Shift+click (`setCompare`, over rows for the other side's default, turning a
layer Compare into a results one); a view-bar button beside the peek (`compareLayerBtn`, icon `comparelayer`,
`toggleCompareLayer`: the active layer); the layer menu's *Compare without this layer* (not on a multi-selection; a
reference has no row there) and, on a set's row, *Compare variants*. `compareLayer` refuses a reference or a control
layer ("not part of the picture"), takes a set's row as its shown member, and starts on a hidden layer with "X is hidden:
both sides are the same". **One at a time:** `startCompare` replaces either; the divider's place is kept
(`_compareSplit`, saved by `endCompare`, taken by the next start); Esc and the MCP `compare` command's `enabled: false`
call `endCompare` (before, the command's off would have started a results Compare from a layer one); the two load paths
of `inpaint_ed_histpanel.js` end it quietly. **B follows:** `showVariant` asks `compareStepTarget` for a step (a step
that would land on A's variant while two of its set are compared steps once more, when the set has more than two) and
calls `compareFollow` after the switch (B takes the shown member; a without / with of the set's row follows the shown
member too). **The peek wins:** the divider and labels are not drawn and the divider cannot be dragged while
`peekBase` is on; the Compare is back when the peek ends. **Labels** (`compareLabels`): "A · Result 1, variant 2" (the
row's name, `compareName`) and "Without · X" / "With · X". A side's layer gone (a delete, a discard) ends the Compare at
the next frame (`compareGone`), its word after the operation's own status line (a microtask). **`snapTargets`**
(`inpaint_ed_geometry.js`): a results Compare counts the two sides and no other result, or for a local pair none of the
set's other members and every other layer by its eye; a without / with counts every shown layer (its right side);
while the peek is on, the eyes. **Decided unattended:** Q16 had no recommendation written in §10, so **no hold key**: the
button and the menu only (the peek's `\` stays the one held key; a held key can come with item 83's table); the
without / with button sits in the view bar, not in the History header; the menu's entry is hidden for a multi-selection;
a step skips A's variant (the plan's "B steps through the others"), an explicit pick (a history thumbnail) does not.
Not built: MCP `compare`'s new parameters and answer (V5). **Tests:** `tools/variants_compare_test.py` (the gate
`variants` runs it fourth): `results_two_variants_keep_the_other_area` (a set of three and another area's result; each
side read through `withCompareSide` equals the picture with that variant shown, byte for byte, the other result on side
A; the screen's pixels left and right of the divider), `b_follows_the_switch` (Alt+. / Alt+, with A held and A's variant
skipped, the row's ◀, a mixed pair's side A the other result alone), `without_with_a_filter_layer` and
`without_with_an_image_layer_with_match` (a blur filter, then an `image` layer with its colour match, each under a
colour-matched layer: side A equals the picture with the layer hidden, side B the picture, read in both orders after
the screen drew), `refusals_words_esc_peek_and_menus`, `snap_targets_follow_the_compare`. One mutant (the version bumps
of `withCompareSide` removed): `without_with_an_image_layer_with_match` went red (side B took side A's statistics,
93,600 bytes off). **Gates** (`v4`, both backends): `variants editor relight` green; on tiles `mcp` green and
`commands` red at `refs_over_cap` ("Result 9 is a new layer: the layer it was to be a variant of is gone", a note the
step does not expect), the same on `c545cadd` before V4: a V2 / C landing left for the main loop (V5 or V6); `lint`
0 errors, `types` ok.
**The fix of `refs_over_cap`, 2026-12-17 (`a166bf6c`).** The landing logic, not the step: a local run of an earlier
`commands` step whose prompt never ended (the gate's stubbed queue; in use a prompt ComfyUI lost, a restart) kept the
box's reservation open (`out` 1), so a later API run on the same box took the same reservation, its landing was recorded
as the reservation's layer, the step removed that layer, and the next run on the box was "expected" to join it and said
"the layer it was to be a variant of is gone" for a layer nobody had asked about. **Decided unattended:** a recorded layer
that is gone is no target: `landAsVariant` lands the run as the box's first again, silently, and records it in the gone
layer's place (`VariantReservations.record(id, layer, replace)`); a set or a plain layer the click named (`v.set`,
`v.of`) that went during the run keeps its word. A reservation that outlives its runs is otherwise harmless (its key is
the box, its target the recorded layer, which the rule at the click would find anyway); it is not expired. Step
`first_landing_deleted_the_rest_start_again` (`tools/variants_test.py`: three queued local runs, the first's layer
deleted before the second lands: the second a plain layer with no word, the third joins it, no reservation left), red
with the old lookup.
**V5, 2026-12-17 (branch `variants`), MCP.** **Rows:** `commands_util.js` `rowsOf(ed)` (the editor's `rowLayers`) for
`list_layers`, `status` (`layers`, `results` counts result rows), `list_documents`' `layers` count, `merge_down`'s and
`move_layer`'s answers, `remove_layer`'s count, and the plugin API's `layers()` (`renderer/plugins.js`). `layerSummary`
adds `variants` (`variantInfo`: `{ set, shown, count, items: [{ id, index, shown, seed, mode, prompt }] }`) to a member
and `variant_hidden: true` to a hidden one. **`findLayer`** takes `{ hidden }`: names and parts of names over rows only;
a hidden member's id is refused with "layer L... is variant 1 of 3 of R3 and not shown: set_variant shows it" unless
`hidden` (set_variant, edit_variants, compare, the plugin API's `layer()` / `rawLayer()`). **`set_variant`** `{ layer,
index | step }` (`showVariant`; a hidden id alone shows it; neither on a shown one is refused; the merged undo step is
V1's) answers the shown member's summary, `variant` and `status`. **`edit_variants`** `{ layer, action, index, layers }`
(destructive): remove (`discardVariant` with the shown member, `index`'s or the hidden id's), keep and split (the shown
one only: an `index` or a hidden id is refused with "works on the shown variant: set_variant shows another first", so
each stays one undo step), join (`layer` and `layers`, two or more result rows, `joinAsVariants`); a locked row and a
layer that is not a result are refused by name; answers the row afterwards (`layer`, `variant`), the row count and the
status. **`remove_layer`** says in its description that a set goes with its variants and answers `variants_removed`.
**`generate`:** V2 / C's answer stood (`landed_as`, `variant`, `variants`, `count`); `each_area`'s `layers` entries now
carry `landed_as` and `variant` (`variantOf`). **`compare`** `{ enabled, a, b, layer, split }`: `a` / `b` result layers
or variants (a hidden id allowed; with a results Compare on, one side alone replaces that side; both missing refused, the
same layer refused, a layer that is not a result refused), `layer` the without / with (`compareLayer`, a hidden id takes
its row), `split` 0.05-0.95 (kept in `_compareSplit` when none is on), `enabled` false ends either, true starts the
History button's Compare, left out toggles; answers `{ compare, mode, a, b, layer, split, labels, status }`.
**The assistant:** `index.js` `findLayer` keeps a hidden variant's id that a row's `variants.items` lists (the command
decides); `policy.js` `layerOf` maps such an id to its row; `set_variant` AUTO; `edit_variants` split AUTO, remove /
keep AUTO only when the chat made every variant that goes, join only when it made every layer joined, else ASK;
`remove_layer` of a set AUTO only when the chat made every variant ("removes a layer you made, with all its variants").
`compare` stays a read (AUTO). `docs/ASSISTANT.md` says so. **Counts:** 137 tools (117 core, 20 from the plugins):
`docs/COMMANDS.md` regenerated (`commands_doc`, which also took the earlier unrecorded changes of `generate`, the
provider and LoRA family lists), README, `docs/MCP.md`; the `.mcpb` manifest takes its tools from `COMMANDS.md`.
**Decided unattended:** keep / split take no index (one undo step each, as §7 says); `list_documents` counts rows;
set_variant runs unasked (it loses nothing), as does split. **Tests:** `tools/variants_mcp_test.py` (the gate `variants`
runs it fifth): `rows_in_list_layers_status_and_plugins`, `hidden_variant_refused_by_name_and_id`,
`set_variant_index_step_and_id`, `edit_variants_remove_keep_split_join`, `remove_layer_takes_the_set`,
`compare_both_modes`; `each_area_twice` checks the answer's `landed_as` / `variant`; `tools/assistant_test.js`
`variants_policy_rows` (17 rows) and `a_hidden_variant_id_resolves_to_itself`. **Gates** (`v5t`, tiles, `--offline`): `mcp commands assistant mcpb variants lint
types` green (`commands` green again since the fix: `v5fix`); `lint` 0 errors (its 26 warnings are older). Not run: the
canvas backend (no pixel path changed), the exe.
**V6, 2026-12-17 (branch `variants`), the docs, the 15k look, the review.** **Docs** (`978eea31`): `docs/MANUAL.md` the
chapters *Variants of a result* (slug `variants`: the landing, *Same area again*, Shift+Generate / Ctrl+Shift+Enter, the
Count, the row and its keys, the shared and own fields, the row menu, the operations on the row, the history marks,
exports, memory, agents) and *Compare* (slug `compare`, both modes; there was no Compare text before), first-edit's
"Generate again" line, the shortcuts chapter (Alt+, / Alt+., Escape ends a Compare, Ctrl+Shift+Enter;
`tools/manual_test.js` PASS; `manual_sync.js` not run, the release does it); README's line under the colour match;
`docs/TESTING.md` the gate's five files; `docs/DOCUMENTS.md` the history's `sel`; CLAUDE.md's gate list (`minimax
compatimage commands_doc node` were missing). **The 15k look** (`docs/measurements/variants_2026-12-17/`, a dev
instance on 9571, eight 3,000 x 3,000 variants joined over a 15,000 px base): on tiles the eight layers cost 320 MB of
arena (288 MB of pixels), the set and 16 switches nothing more; a switch 6 ms, its frame 22 ms at fit and at 1:1 (a
plain redraw after a change of the layer 28-29 ms), one undo step for the switches; on canvases 1:1 the frame 281 ms,
below the 332 ms any redraw of that view costs there, the switch call itself 51 ms at 1:1 (not looked into: the canvas
backend is the escape hatch). **The review** (three reviewer agents, each on its own files: the compositor and the
walks; the landing, count and reservations; the row, the operations, Compare and MCP; every finding checked against
the code, `d3a44360`): (1) **two areas with one crop box joined** (the crop grows a small selection to the model's
least size and clamps it to the picture, so two blemishes near a corner share a box, and the second hid the first):
the history entry keeps the selection's bounds (`sel`, written at the landing from the plan's `sel`, saved with the
history, moved by `mapExtras`' rectangle maps, dropped by a straighten), `variantTarget` joins only when the selections
overlap by half of the smaller (`sameArea`; an entry without `sel` lets the box decide alone, as before), and the
reservation's key holds the selection (Each area's areas with one crop are two sets now); (2) **the tiles program's
filter steps ran without `omit`**: a filter with whole-picture statistics (Normalise, Haze, Dehaze, Relight) above a
set normalised the variant's crop with the old variant in it; `holdStack` keeps `omit` on the held stack and the band
loop holds it in `_omit` around `bandFilter` (the editor step's new Normalise filter; the mutant without the hold red,
`readBoxBytes` 240,000 bytes off); (3) **the assistant's `merge_down` of a set's row was AUTO** when the chat owned the
row and the layer below, though merge down drops the hidden variants, the user's included: AUTO only when the chat made
every one; a counted `generate` now names every landed variant as the chat's (`withVariantIds`, `idsNamedBy`), so its
own sets no longer ask; (4) **a landing cancelled a transform of its target not applied yet**: it is a layer of its own
then, with "X was being transformed"; (5) a discard of the active shown variant left no active layer (the check ran
after `dropVariantRefs` had cleared it); (6) Compare did not follow a variant that landed (`compareFollow` from
`landAsVariant`), and in a set of two a step put A's variant on both sides (the sides change places); (7) a hidden
member kept its own opacity and blend mode, so a Compare side drew it unlike the row: `normalizeVariants` hands the
row's on (rule 4 grows); (8) a layer clipped to a set vanished on a Compare side drawing a hidden member: `clipBaseOf`
takes the side's member as the base while `compareShow` is a member of the base's set (all walks ask it); (9) a second
click (Ctrl+Enter, an agent) while a local count was still sending took its seeds and its Cancel: refused while
`_countRun` is on; with a fixed seed the field goes back to the count's first after it (it was left at run n's, so the
next click paid for a duplicate); (10) a reservation's recorded layer locked or no longer a result since is not left out
of the next run's crop; a plain target that an earlier landing of the click made a set resolves to its row (its match
was copied from a hidden member); `move_layer`'s `index` counts rows. **Decided unattended:** "the same area" is the
crop box and an overlap of half of the smaller selection (Q1 had said the box alone; the review's case is ordinary
retouching); a fixed seed restores the count's first. **Not fixed** (left as they are): a stroke held on the target
when a variant lands ends in the now-hidden member (nothing lost; a switch shows it); a reservation whose prompt
ComfyUI lost is never expired (harmless since `a166bf6c`); `normalizeVariants` electing a shown member that failed to
load leaves the row hidden (nothing lost). **Tests:** `variants_test.js` (62 checks: `sameArea`, the target with `sel`,
two reservations, normalize's opacity / blend), `variants_row_test.py` `review_discard_landing_and_compare_follow`, the
editor step `a_pass_without_a_layer_equals_the_picture_with_it_hidden` with a Normalise filter, `assistant_test.js`
three `merge_down` rows and `a_counted_generate_names_every_variant`. **Gates** (`v6`, both backends, sequential, never
sharded, `--offline`): `lint types variants editor document docux groups clip layered export composite pixels generate
areas mcp commands` all green on tiles (`v6-tiles`, `v6-tiles-serial`); on canvases everything green but `editor`, whose
omit step failed in its Compare part: the step's new Normalise filter (added for fix 2) answered that part, which sets
`compareShow` by hand without `withCompareSide`'s version bumps, from the pass before (a test artifact; a real Compare
bumps); the filter is removed before that part, the step green on both backends (`v6c1`, `v6t1`), then the whole
`editor` gate on canvases again, green, 154 of 154 steps (`v6-canvas-editor`). Not run: the exe (the release does it).
**Item 60 is built: merge `variants` into `main` with 0.1.65.**


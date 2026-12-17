# Variants at 15k (item 60, V6), 2026-12-17

A 15,000 x 15,000 document (a painted base), eight result layers of 3,000 x 3,000 on one box, joined into one set
(`ed.joinAsVariants`), then nine switches (`showVariant(shown, { step: 1 })`, the first one dropped as a warm-up) at the
fit view and at 1:1 on the set's middle. A dev instance on port 9571 with its own profile, `--no-comfy`, the machine's
RTX 5090; `v15k.py` is the script (`SCUMBLE_CDP_PORT=9571 python v15k.py out.json`; `SCUMBLE_TILES=0` for the canvas
backend), `tiles.json` and `canvas.json` its answers. Each figure is [median, max] in ms.

| | tiles (the default) | canvases |
|---|---|---|
| tile arena after the base | 896 MB | - |
| after the eight layers | 1,216 MB (+320 MB: 1,152 tiles, 8 x 144; 288 MB of pixels) | - |
| after the join | 1,216 MB (the set costs nothing of its own) | - |
| JS heap after the join | 441 MB | 22 MB |
| after 16 switches | 1,216 MB, heap 438 MB (nothing kept per switch) | heap 20 MB |
| the switch itself, fit | 6.2 / 6.5 | 6.2 / 6.8 |
| its frame, fit | 22.4 / 23.1 | 23.0 / 28.0 |
| until the mips settled, fit | 23.0 / 23.8 | 32.3 / 36.9 |
| the switch itself, 1:1 | 6.0 / 6.4 | 51.0 / 51.8 |
| its frame, 1:1 | 22.5 / 22.8 | 280.7 / 290.2 |
| a plain redraw of the changed result layer, for comparison (fit / 1:1) | 27.6 / 29.3 | - / 332.1 |

Read: on tiles a switch is about 6 ms and its frame about 22 ms, less than a redraw after a change of the same layer
(28-29 ms); the hidden members cost what their pixels cost and nothing more; the switches leave one undo step (the join's
and the merged switches': `undo_steps` 2). On the canvas backend the 1:1 frame costs 281 ms, below the 332 ms that any
redraw of that view costs there (the canvas backend's own 15k cost, not the switch's); its switch call is 51 ms at 1:1
and 6 ms at fit (where the 45 ms go was not looked into). The canvas backend is the escape hatch, tiles
the default, so nothing is changed for it.

"""V6's 15k look: a 15,000 px document, a set of eight 3,000 x 3,000 variants, the memory and the time of a switch.
Run against a dev instance: SCUMBLE_CDP_PORT=9571 python v15k.py <out.json>"""
import asyncio, json, os, sys
sys.path.insert(0, "F:/canvas/tools")
from cdp import session  # noqa: E402

W = int(os.environ.get("V15K_W", "15000"))
H = int(os.environ.get("V15K_H", "15000"))
VS = int(os.environ.get("V15K_V", "3000"))

BODY = """
(async () => {
    const W = %d, H = %d, VS = %d;
    const shell = await import("./shell.js");
    const A = await import("./editor/inpaint_arena.js");
    const P = await import("./editor/inpaint_pixels.js");
    const mem = () => ({ arenaMB: +(A.arenaStats().bytes / 1048576).toFixed(0), arenaSlots: A.arenaStats().slots, heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(0) : null });
    const ed = shell.newDocument();
    shell.activate(ed);
    await new Promise((r) => setTimeout(r, 300));
    ed.resizeCanvas();
    const mk = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
    const paint = (c, hue, n) => {
        const x = c.getContext("2d");
        const g = x.createLinearGradient(0, 0, c.width, c.height);
        g.addColorStop(0, "hsl(" + hue + ",70%%,45%%)"); g.addColorStop(1, "hsl(" + ((hue + 90) %% 360) + ",70%%,25%%)");
        x.fillStyle = g; x.fillRect(0, 0, c.width, c.height);
        x.globalAlpha = 0.7;
        for (let i = 0; i < n; i++) { x.fillStyle = "hsl(" + ((i * 37 + hue) %% 360) + ",80%%,55%%)"; x.beginPath(); x.arc((i * 977) %% c.width, (i * 613) %% c.height, Math.max(8, c.width / 40), 0, Math.PI * 2); x.fill(); }
        x.globalAlpha = 1;
        return c;
    };
    const out = { size: [W, H], variant: VS, tiles: !!ed.tileMode, empty: mem() };
    const base = paint(mk(W, H), 210, 60);
    Object.defineProperty(base, "naturalWidth", { value: W });
    Object.defineProperty(base, "naturalHeight", { value: H });
    await ed.setBase({ filename: "v15k.png", subfolder: "inpaint_canvas", type: "input" }, base, { keepLayers: false });
    base.width = 1;
    ed.fitView(); ed.draw(); await ed.mipsSettled(); ed.draw();
    out.base = mem();
    const x0 = Math.round(W / 3), y0 = Math.round(H / 3);
    const ls = [];
    for (let i = 0; i < 8; i++) {
        const c = paint(mk(VS, VS), i * 45, 40);
        const l = ed.addLayer({ name: "R" + (i + 1), kind: "result", px: ed.pixels.Layer.fromCanvas(c), x: x0, y: y0, w: VS, h: VS, ref: null, dirty: true });
        c.width = 1;
        ed.history.push({ name: l.name, layerId: l.id, ref: null, x: x0, y: y0, w: VS, h: VS, seed: 1000 + i, mode: "api", prompt: "v" + i });
        ls.push(l);
    }
    ed.draw(); await ed.mipsSettled(); ed.draw();
    out.eight_layers = mem();
    const set = ed.joinAsVariants(ls);
    if (typeof set !== "string") throw new Error("join: " + ed.status);
    ed.draw(); await ed.mipsSettled(); ed.draw();
    out.joined = mem();
    out.members = ed.layers.filter((l) => l.vset === set).length;
    const settle = () => { for (const c of [ed.viewCanvas, ed.sceneCanvas, ed.canvas]) { try { if (c) c.getContext("2d").getImageData(0, 0, 1, 1); } catch (_) {} } try { const comp = ed.compositor(); if (comp) comp.gl.finish(); } catch (_) {} };
    const shown = () => ed.layers.find((l) => l.vset === set && l.vshown);
    const times = async (label) => {
        const sw = [], fr = [], st = [];
        for (let k = 0; k < 9; k++) {
            await ed.mipsSettled(); ed.sceneSig = null; ed.draw(); settle();
            await new Promise((r) => setTimeout(r, 50));
            const t0 = performance.now();
            ed.showVariant(shown(), { step: 1 });
            const t1 = performance.now();
            ed.draw(); settle();
            const t2 = performance.now();
            await ed.mipsSettled(); ed.draw(); settle();
            const t3 = performance.now();
            if (k > 0) { sw.push(t1 - t0); fr.push(t2 - t1); st.push(t3 - t1); }   // the first one warms
        }
        const med = (a) => +a.slice().sort((p, q) => p - q)[a.length >> 1].toFixed(1);
        const max = (a) => +Math.max(...a).toFixed(1);
        out[label] = { switch_ms: [med(sw), max(sw)], frame_ms: [med(fr), max(fr)], settled_ms: [med(st), max(st)], n: sw.length };
    };
    ed.fitView(); ed.draw(); await ed.mipsSettled();
    await times("fit");
    // 1:1 on the set's middle
    ed.view.angle = 0; ed.view.scale = 1; ed.view.x = ed.width / 2 - (x0 + VS / 2); ed.view.y = ed.height / 2 - (y0 + VS / 2);
    ed.draw(); await ed.mipsSettled();
    await times("one_to_one");
    out.after_switches = mem();
    out.undo_steps = ed.undo.length;
    return out;
})()
""" % (W, H, VS)


async def main():
    out_path = sys.argv[1]
    async def run(c):
        return await c.eval(BODY, timeout=900)
    res = await session(run)
    print(json.dumps(res, indent=1))
    with open(out_path, "w", encoding="utf-8", newline=chr(10)) as f:
        json.dump(res, f, indent=1)

asyncio.run(main())

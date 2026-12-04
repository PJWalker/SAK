// Force-directed link graph on a canvas. Returns a stop() function.
export function drawGraph(canvas, index, { focus, onOpen }) {
  const dpr = devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const col = (v) => css.getPropertyValue(v).trim();

  // edges
  const edges = [];
  const adj = new Map();
  for (const n of index.notes.values()) {
    for (const l of n.links) {
      const t = index.resolve(l.target, n.path);
      if (t && t !== n.path) {
        edges.push([n.path, t]);
        (adj.get(n.path) || adj.set(n.path, new Set()).get(n.path)).add(t);
        (adj.get(t) || adj.set(t, new Set()).get(t)).add(n.path);
      }
    }
  }
  let keep = null;
  if (focus) {
    keep = new Set([focus]);
    for (let depth = 0; depth < 2; depth++) for (const p of [...keep]) for (const q of adj.get(p) || []) keep.add(q);
  }
  const paths = [...index.notes.keys()].filter((p) => !keep || keep.has(p));
  const nodes = paths.map((p, i) => {
    const a = (i / paths.length) * Math.PI * 2;
    const r = Math.min(W, H) * 0.3 * (0.6 + Math.random() * 0.4);
    return { p, title: index.notes.get(p).title, x: W / 2 + Math.cos(a) * r, y: H / 2 + Math.sin(a) * r, vx: 0, vy: 0, deg: adj.get(p)?.size || 0 };
  });
  const byPath = new Map(nodes.map((n) => [n.p, n]));
  const E = edges.filter(([a, b]) => byPath.has(a) && byPath.has(b)).map(([a, b]) => [byPath.get(a), byPath.get(b)]);

  let view = { x: 0, y: 0, k: 1 }, hover = null, drag = null, alpha = 1, raf;
  const toWorld = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k }; };
  const hit = (pt) => nodes.find((n) => (n.x - pt.x) ** 2 + (n.y - pt.y) ** 2 < (radius(n) + 4) ** 2);
  const radius = (n) => 3.5 + Math.sqrt(n.deg) * 2.2 + (n.p === focus ? 3 : 0);

  function step() {
    if (alpha > 0.005) {
      const k = Math.sqrt((W * H) / Math.max(1, nodes.length)) * 0.55;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy || 0.01;
          if (d2 > 250000) continue;
          const f = (k * k) / d2 * 0.08;
          a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
        }
      }
      for (const [a, b] of E) {
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = (d - k) / d * 0.04;
        a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
      for (const n of nodes) {
        n.vx += (W / 2 - n.x) * 0.004; n.vy += (H / 2 - n.y) * 0.004;
        if (n === drag) { n.vx = n.vy = 0; continue; }
        n.x += n.vx * alpha; n.y += n.vy * alpha; n.vx *= 0.6; n.vy *= 0.6;
      }
      alpha *= 0.985;
    }
    draw();
    raf = requestAnimationFrame(step);
  }

  function draw() {
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.translate(view.x, view.y);
    ctx.scale(view.k, view.k);
    const near = hover ? new Set([hover.p, ...(adj.get(hover.p) || [])]) : null;
    ctx.lineWidth = 1 / view.k;
    for (const [a, b] of E) {
      const on = near && near.has(a.p) && near.has(b.p) && (a === hover || b === hover);
      ctx.strokeStyle = on ? col('--accent') : col('--line-2');
      ctx.globalAlpha = near && !on ? 0.25 : 0.9;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (const n of nodes) {
      ctx.globalAlpha = near && !near.has(n.p) ? 0.25 : 1;
      ctx.fillStyle = n.p === focus || n === hover ? col('--accent') : n.deg ? col('--mention') : col('--ink-3');
      ctx.beginPath(); ctx.arc(n.x, n.y, radius(n), 0, Math.PI * 2); ctx.fill();
      if (view.k > 0.7 || n === hover || n.p === focus || n.deg > 4 || (near && near.has(n.p))) {
        ctx.fillStyle = col('--ink-2');
        ctx.font = `${12 / Math.max(1, view.k * 0.9)}px ${col('--font')}`;
        ctx.textAlign = 'center';
        ctx.fillText(n.title.length > 40 ? n.title.slice(0, 38) + '…' : n.title, n.x, n.y + radius(n) + 13 / view.k);
      }
    }
    ctx.restore();
  }

  const onMove = (e) => {
    const pt = toWorld(e);
    if (drag) { drag.x = pt.x; drag.y = pt.y; alpha = Math.max(alpha, 0.3); return; }
    if (panning) { view.x += e.movementX; view.y += e.movementY; return; }
    hover = hit(pt) || null;
    canvas.style.cursor = hover ? 'pointer' : 'grab';
  };
  let panning = false, downAt = null;
  const onDown = (e) => { const n = hit(toWorld(e)); downAt = { x: e.clientX, y: e.clientY }; if (n) drag = n; else panning = true; canvas.setPointerCapture(e.pointerId); };
  const onUp = (e) => {
    const moved = downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4;
    if (drag && !moved) onOpen(drag.p);
    drag = null; panning = false;
  };
  const onWheel = (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const f = Math.exp(-e.deltaY * 0.0015);
    view.x = mx - (mx - view.x) * f; view.y = my - (my - view.y) * f; view.k *= f;
  };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  step();
  return () => {
    cancelAnimationFrame(raf);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('wheel', onWheel);
  };
}

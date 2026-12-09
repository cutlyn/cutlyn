// Live hover preview for a transition: renders it with the real compositor on two sample pictures,
// so what you see in the library is exactly what you get in the edit.
import { useEffect, useRef } from "react";
import { Compositor } from "../engine/compositor";
import { findTransition } from "../state/packs";
import { baseClip } from "../state/store";
import type { Project } from "../types";

const W = 320, H = 200;
let shared: { canvas: HTMLCanvasElement; comp: Compositor; a: HTMLCanvasElement; b: HTMLCanvasElement } | null = null;

/** Two pictures with enough detail (edges, circles, text) that blurs and warps read clearly. */
function picture(kind: "a" | "b") {
  const c = document.createElement("canvas"); c.width = W * 2; c.height = H * 2; const g = c.getContext("2d")!;
  const s = 2; g.scale(s, s);
  const grad = g.createLinearGradient(0, 0, W, H);
  if (kind === "a") { grad.addColorStop(0, "#2b1a5e"); grad.addColorStop(0.55, "#7d3cff"); grad.addColorStop(1, "#ff7a59"); }
  else { grad.addColorStop(0, "#04303a"); grad.addColorStop(0.5, "#0e8fa3"); grad.addColorStop(1, "#b6f3ff"); }
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  if (kind === "a") {
    g.fillStyle = "#ffd36e"; g.beginPath(); g.arc(W * 0.68, H * 0.42, 34, 0, Math.PI * 2); g.fill();
    g.fillStyle = "rgba(10,6,30,.85)"; g.beginPath(); g.moveTo(0, H); g.lineTo(W * 0.3, H * 0.55); g.lineTo(W * 0.52, H * 0.78); g.lineTo(W * 0.75, H * 0.5); g.lineTo(W, H * 0.8); g.lineTo(W, H); g.fill();
  } else {
    g.strokeStyle = "rgba(255,255,255,.35)"; g.lineWidth = 3;
    for (let i = -4; i < 12; i++) { g.beginPath(); g.moveTo(i * 34, 0); g.lineTo(i * 34 + 120, H); g.stroke(); }
    g.fillStyle = "#ffffff"; g.beginPath(); g.arc(W * 0.3, H * 0.5, 26, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = "#fff"; g.font = "900 56px system-ui, -apple-system, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.shadowColor = "rgba(0,0,0,.45)"; g.shadowBlur = 8; g.fillText(kind === "a" ? "A" : "B", kind === "a" ? W * 0.3 : W * 0.68, H * 0.5);
  return c;
}

function getShared() {
  if (shared) return shared;
  const canvas = document.createElement("canvas"); canvas.className = "tr-live";
  const comp = new Compositor(canvas); comp.resize(W, H);
  shared = { canvas, comp, a: picture("a"), b: picture("b") };
  return shared;
}

function project(id: string, d: number): Project {
  const a = baseClip({ trackId: "t", kind: "image", start: 0, duration: 2 }); a.id = "pa";
  const b = baseClip({ trackId: "t", kind: "image", start: 2, duration: 2 }); b.id = "pb";
  b.transitionIn = { type: id, duration: d, params: {} };
  return {
    version: 1, id: "preview", name: "preview", width: W, height: H, fps: 30, background: "#000000",
    tracks: [{ id: "t", kind: "video", name: "V", muted: false, hidden: false, locked: false }], clips: [a, b], media: [],
    look: null, adjust: {}, beatSourceClipId: null, markers: [],
  } as Project;
}

/** Mounts the shared preview canvas into this card while it's hovered and loops the transition. */
export function LiveTransition({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let s: ReturnType<typeof getShared>;
    try { s = getShared(); } catch { return; }
    const t = findTransition(id); const d = Math.max(0.25, t?.duration || 0.4);
    const p = project(id, d);
    const pad = 0.35, from = 2 - d / 2 - pad, len = d + pad * 2, slow = d < 0.6 ? 1.6 : 1.2; // a bit slowed so it reads
    host.current?.appendChild(s.canvas);
    const src = (c: { id: string }) => (c.id === "pa" ? s.a : s.b);
    const t0 = performance.now(); let raf = 0;
    const tick = () => {
      const u = (((performance.now() - t0) / 1000 / slow) % (len + 0.25));
      try { s.comp.render(p, from + Math.min(u, len), src); } catch { /* preview only */ }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); if (s.canvas.parentElement === host.current) host.current?.removeChild(s.canvas); };
  }, [id]);
  return <div ref={host} className="tr-live-host" />;
}

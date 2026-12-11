// Shot search ranking: frames (CLIP numbers, see electron/clipper.cjs) are scored against the words, and neighbouring
// frames that match about as well are joined into one moment.
import type { ShotScan } from "./media";

export interface ShotHit { mediaId: string; start: number; end: number; t: number; score: number; thumb: string; size: [number, number] }

const dot = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/** The words as CLIP sees them best: the plain words and "a frame showing …" averaged. */
export function queryTexts(q: string) { const s = q.trim(); return [s, `a video frame of ${s}`]; }
export function mixQuery(embs: number[][]) {
  const v = embs[0].map((_, i) => embs.reduce((a, e) => a + e[i], 0));
  const n = Math.sqrt(dot(v, v)) || 1; return v.map((x) => x / n);
}

/**
 * Best moments for `q` (unit-length numbers) across scans, best first.
 */
export function rankShots(scans: Record<string, ShotScan>, q: number[], { limit = 12, minLen = 1, maxLen = 6 } = {}): ShotHit[] {
  // each frame's match (a video where every frame matches is a good find, so scores aren't evened out per video)
  const scored = new Map<string, number[]>(), all: { mediaId: string; i: number; s: number }[] = [];
  for (const [mediaId, sc] of Object.entries(scans)) {
    if (!sc.frames.length) continue;
    const adj = sc.frames.map((f) => dot(f.emb, q)); scored.set(mediaId, adj);
    adj.forEach((s, i) => all.push({ mediaId, i, s }));
  }
  all.sort((a, b) => b.s - a.s);
  const used = new Set<string>(), hits: ShotHit[] = [];
  for (const top of all) {
    if (hits.length >= limit) break;
    if (used.has(`${top.mediaId}:${top.i}`)) continue;
    const sc = scans[top.mediaId], adj = scored.get(top.mediaId)!, step = sc.step, keep = top.s - 0.02;
    const ok = (i: number) => !used.has(`${top.mediaId}:${i}`) && adj[i] >= keep;
    let a = top.i, b = top.i;
    while (a > 0 && ok(a - 1) && (b - a + 2) * step <= maxLen) a--;
    while (b < adj.length - 1 && ok(b + 1) && (b - a + 2) * step <= maxLen) b++;
    for (let i = a; i <= b; i++) used.add(`${top.mediaId}:${i}`);
    let start = sc.frames[a].t - step / 2, end = sc.frames[b].t + step / 2;
    if (end - start < minLen) { const mid = (start + end) / 2; start = mid - minLen / 2; end = mid + minLen / 2; }
    hits.push({ mediaId: top.mediaId, start: Math.max(0, start), end, t: sc.frames[top.i].t, score: top.s, thumb: sc.thumbs[top.i], size: sc.thumb });
  }
  return hits;
}

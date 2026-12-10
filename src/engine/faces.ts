// Character finder maths: group the faces found in the videos into people, and turn a person's faces into moments.
import type { FaceHit } from "./media";

export interface FaceRef { mediaId: string; i: number; f: FaceHit }
export interface Person { id: string; faces: FaceRef[]; best: FaceRef; centroid: number[] }
export interface Moment { mediaId: string; start: number; end: number; best: FaceRef; n: number }

/** Two faces of the same person score above this (SFace's own threshold is 0.363). */
export const SAME = 0.4;

const dot = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const norm = (v: number[]) => { const n = Math.sqrt(dot(v, v)) || 1; return v.map((x) => x / n); };
function mean(faces: FaceRef[]) {
  const m = new Array(faces[0].f.emb.length).fill(0);
  for (const r of faces) for (let i = 0; i < m.length; i++) m[i] += r.f.emb[i];
  return norm(m);
}

/**
 * Group faces into people. Clearest faces go first and start a person; each other face joins the person it's most
 * like (if alike enough); then people that turned out alike are merged. Fast enough for thousands of faces.
 */
export function groupPeople(all: FaceRef[]): Person[] {
  const sorted = [...all].sort((a, b) => b.f.score * b.f.box[2] - a.f.score * a.f.box[2]);
  let groups: { faces: FaceRef[]; sum: number[]; c: number[] }[] = [];
  for (const r of sorted) {
    let best = -1, bi = -1;
    for (let g = 0; g < groups.length; g++) { const s = dot(groups[g].c, r.f.emb); if (s > best) { best = s; bi = g; } }
    if (best >= SAME) {
      const g = groups[bi]; g.faces.push(r);
      for (let i = 0; i < g.sum.length; i++) g.sum[i] += r.f.emb[i];
      g.c = norm(g.sum);
    } else groups.push({ faces: [r], sum: [...r.f.emb], c: [...r.f.emb] });
  }
  // merge look-alike groups (the same person seen first from two angles)
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) {
      if (dot(groups[a].c, groups[b].c) >= SAME + 0.05) {
        const A = groups[a], B = groups[b]; A.faces.push(...B.faces);
        for (let i = 0; i < A.sum.length; i++) A.sum[i] += B.sum[i];
        A.c = norm(A.sum); groups.splice(b, 1); merged = true; break outer;
      }
    }
  }
  groups.sort((a, b) => b.faces.length - a.faces.length);
  return groups.map((g, k) => {
    const best = g.faces.reduce((x, y) => (y.f.score * y.f.box[2] > x.f.score * x.f.box[2] ? y : x));
    return { id: `person${k}`, faces: g.faces, best, centroid: mean(g.faces) };
  });
}

/** The moments a person is on screen: faces in the same file close in time become one moment. */
export function momentsOf(p: Person, step: (mediaId: string) => number): Moment[] {
  const byMedia = new Map<string, FaceRef[]>();
  for (const r of p.faces) { const l = byMedia.get(r.mediaId) || []; l.push(r); byMedia.set(r.mediaId, l); }
  const out: Moment[] = [];
  for (const [mediaId, list] of byMedia) {
    const s = step(mediaId);
    list.sort((a, b) => a.f.t - b.f.t);
    let cur: Moment | null = null;
    for (const r of list) {
      if (cur && r.f.t - cur.end <= s * 1.6) {
        cur.end = r.f.t + s / 2; cur.n++;
        if (r.f.score * r.f.box[2] > cur.best.f.score * cur.best.f.box[2]) cur.best = r;
      } else {
        cur = { mediaId, start: Math.max(0, r.f.t - s / 2), end: r.f.t + s / 2, best: r, n: 1 };
        out.push(cur);
      }
    }
  }
  return out;
}

/** Which person (if any) is most on screen between t0 and t1 of a media file. */
export function personIn(people: Person[], mediaId: string, t0: number, t1: number) {
  let best: Person | null = null, n = 0;
  for (const p of people) {
    const k = p.faces.filter((r) => r.mediaId === mediaId && r.f.t >= t0 && r.f.t <= t1).length;
    if (k > n) { n = k; best = p; }
  }
  return best;
}

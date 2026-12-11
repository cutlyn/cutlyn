// Keyframes for anything on a clip: its transform (x, y, scale…) and every number setting of its effects
// (like Alight Motion / After Effects, where any slider can be animated).
// A property is named by a PropId: a Transform key ("scale"), or "fx:<effect uid>:<param key>".
// Effect keys live on the effect (EffectInst.keys[param]); times are seconds from the clip's start, like transform keys.
import type { Clip, EffectInst, Keyframe, Transform } from "../types";
import { keyEase } from "./motion";

export type PropId = keyof Transform | `fx:${string}:${string}`;

const smooth = (x: number) => x * x * (3 - 2 * x);
/** The value of a key list at time t (before the first key: its value; after the last: its value). */
export function sampleKf(kf: Keyframe[], t: number): number {
  if (t <= kf[0].t) return kf[0].v;
  for (let i = 0; i < kf.length - 1; i++) {
    const a = kf[i], b = kf[i + 1];
    if (t <= b.t) { const x = (t - a.t) / Math.max(1e-6, b.t - a.t); const u = a.e ? keyEase(a.e)(x) : smooth(x); return a.v + (b.v - a.v) * u; }
  }
  return kf[kf.length - 1].v;
}

export const isFx = (id: string): id is `fx:${string}:${string}` => id.startsWith("fx:");
export function parseFx(id: string): { uid: string; param: string } | null {
  if (!isFx(id)) return null; const i = id.indexOf(":", 3); return i < 0 ? null : { uid: id.slice(3, i), param: id.slice(i + 1) };
}
export const fxId = (e: EffectInst | string, param: string): PropId => `fx:${typeof e === "string" ? e : e.uid}:${param}`;

const TDEF: Partial<Record<keyof Transform, number>> = { scale: 1, opacity: 1 };

/** The keys of a property (undefined when it isn't animated). */
export function keysOf(c: Clip, id: PropId): Keyframe[] | undefined {
  const f = parseFx(id);
  if (!f) return c.keyframes?.[id as keyof Transform];
  return c.effects.find((e) => e.uid === f.uid)?.keys?.[f.param];
}
/** The key list to change (on a draft clip); made if missing. Null if the effect is gone. */
export function keysFor(c: Clip, id: PropId): Keyframe[] | null {
  const f = parseFx(id);
  if (!f) { const k = id as keyof Transform; if (!c.keyframes[k]?.length && c.transform[k] === undefined) c.transform[k] = TDEF[k] ?? 0; return (c.keyframes[k] ||= []); }
  const e = c.effects.find((x) => x.uid === f.uid); if (!e) return null;
  return ((e.keys ||= {})[f.param] ||= []);
}
/** Remove the key list if it's empty (deleting the last key leaves the property at that key's value). */
export function tidyKeys(c: Clip, id: PropId, lastValue?: number) {
  const f = parseFx(id);
  if (!f) { const k = id as keyof Transform; if (!c.keyframes[k]?.length) { if (lastValue !== undefined) c.transform[k] = lastValue; delete c.keyframes[k]; } return; }
  const e = c.effects.find((x) => x.uid === f.uid); if (!e?.keys) return;
  if (!e.keys[f.param]?.length) { if (lastValue !== undefined) e.params[f.param] = lastValue; delete e.keys[f.param]; }
  if (!Object.keys(e.keys).length) delete e.keys;
}
/** The value of a property at `local` seconds into the clip. */
export function valueAt(c: Clip, id: PropId, local: number, fallback = 0): number {
  const kf = keysOf(c, id);
  if (kf?.length) return sampleKf(kf, local);
  const f = parseFx(id);
  if (!f) { const k = id as keyof Transform; return c.transform[k] ?? TDEF[k] ?? 0; }
  return c.effects.find((e) => e.uid === f.uid)?.params[f.param] ?? fallback;
}
/** Set a property's still value (no keys) or the value of the key at `local` (adding one there if it's animated). */
export function setValue(c: Clip, id: PropId, local: number, v: number, near = 1 / 60) {
  const kf = keysOf(c, id);
  if (kf?.length) { const k = kf.find((f) => Math.abs(f.t - local) < near); if (k) k.v = v; else { kf.push({ t: local, v }); kf.sort((a, b) => a.t - b.t); } return; }
  const f = parseFx(id);
  if (!f) { c.transform[id as keyof Transform] = v; return; }
  const e = c.effects.find((x) => x.uid === f.uid); if (e) e.params[f.param] = v;
}
/** An effect's settings at `local` seconds (keyed settings sampled; the rest as set). */
export function fxParamsAt(e: EffectInst, local: number): Record<string, number> {
  if (!e.keys) return e.params;
  const P = { ...e.params };
  for (const [k, kf] of Object.entries(e.keys)) if (kf?.length) P[k] = sampleKf(kf, local);
  return P;
}
/** Every animated property of a clip. */
export function animatedProps(c: Clip): PropId[] {
  const out: PropId[] = (Object.keys(c.keyframes || {}) as (keyof Transform)[]).filter((k) => c.keyframes[k]?.length);
  for (const e of c.effects) for (const [k, kf] of Object.entries(e.keys || {})) if (kf?.length) out.push(fxId(e, k));
  return out;
}
/** Every key list on a clip (for moving, cutting or counting keys). */
export function allKeyLists(c: Clip): Keyframe[][] {
  const out: Keyframe[][] = [];
  for (const kf of Object.values(c.keyframes || {})) if (kf?.length) out.push(kf);
  for (const e of c.effects) for (const kf of Object.values(e.keys || {})) if (kf?.length) out.push(kf);
  return out;
}

/** Cut a key list at `at` seconds: the part before (ending on a key at `at`) and the part after (re-timed to start at 0). */
function cutKeys(kf: Keyframe[], at: number): [Keyframe[], Keyframe[]] {
  const v = sampleKf(kf, at);
  // the eased move a cut lands inside is approximated by straight lines on both sides; keys elsewhere keep their easing
  const left = kf.filter((k) => k.t < at - 1e-6).map((k) => ({ ...k }));
  const right = kf.filter((k) => k.t > at + 1e-6).map((k) => ({ ...k, t: +(k.t - at).toFixed(5) }));
  const atKey = kf.find((k) => Math.abs(k.t - at) <= 1e-6);
  if (left.length) left.push({ t: at, v, ...(atKey?.e ? { e: atKey.e } : {}) });
  if (right.length || atKey) right.unshift({ t: 0, v, ...(atKey?.e ? { e: atKey.e } : left.length && left[left.length - 2]?.e ? { e: left[left.length - 2].e } : {}) });
  return [left.length ? left : [{ t: 0, v }], right.length ? right : [{ t: 0, v }]];
}
/** Splitting a clip at `local`: `left` and `right` are copies of it; their keys are cut so the animation carries on across the cut. */
export function splitKeys(left: Clip, right: Clip, local: number) {
  for (const k of Object.keys(left.keyframes || {}) as (keyof Transform)[]) {
    const kf = left.keyframes[k]; if (!kf?.length) continue;
    const [a, b] = cutKeys(kf, local); left.keyframes[k] = a; right.keyframes[k] = b;
  }
  for (const e of left.effects) {
    const r = right.effects.find((x) => x.uid === e.uid);
    for (const [p, kf] of Object.entries(e.keys || {})) {
      if (!kf?.length) continue; const [a, b] = cutKeys(kf, local); e.keys![p] = a; if (r) (r.keys ||= {})[p] = b;
    }
  }
}

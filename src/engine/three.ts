// 3D layers, the camera and parenting.
//
// Every layer is a flat card. Seen through a perspective camera, a flat card maps to the screen by a 3×3
// "homography", so 3D layers still draw in one pass of the ordinary layer shader (it divides by w), with motion blur,
// effects and grading working exactly as for 2D layers.
//
// World space: pixels, origin at the frame centre, x right, y UP, z AWAY from the viewer.

/** A 4×4 matrix, row-major. */
export type M4 = number[];

export const I4 = (): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function mul(a: M4, b: M4): M4 {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { let s = 0; for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c]; o[r * 4 + c] = s; }
  return o;
}
export const T4 = (x: number, y: number, z: number): M4 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
export const S4 = (x: number, y: number, z = 1): M4 => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const rad = (d: number) => (d * Math.PI) / 180;
/** Tilt: positive turns the top edge away. */
export const RX = (deg: number): M4 => { const c = Math.cos(rad(deg)), s = Math.sin(rad(deg)); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1]; };
/** Turn: positive turns the right edge away. */
export const RY = (deg: number): M4 => { const c = Math.cos(rad(deg)), s = Math.sin(rad(deg)); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
/** Spin in the picture plane: positive is clockwise on screen (like the 2D rotation). */
export const RZ = (deg: number): M4 => { const c = Math.cos(rad(-deg)), s = Math.sin(rad(-deg)); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };

/** What a layer's own transform says at one moment (pixels and degrees; ty is y DOWN like the 2D transform). */
export interface Pose { tx: number; ty: number; tz: number; scale: number; rot: number; rotX: number; rotY: number; ax?: number; ay?: number; az?: number }

/** A layer's own matrix: around its anchor (ax, ay: world px, y up), scale → tilt → turn → spin → move. */
export function localMatrix(p: Pose): M4 {
  const ax = p.ax || 0, ay = p.ay || 0, az = p.az || 0; const s = Math.max(1e-4, p.scale);
  let m = T4(ax + p.tx, ay - p.ty, az + p.tz);
  m = mul(m, RZ(p.rot)); m = mul(m, RY(p.rotY)); m = mul(m, RX(p.rotX)); m = mul(m, S4(s, s, s));
  return mul(m, T4(-ax, -ay, -az));
}

export interface Camera { view: M4; focal: number }
/** Base focal length in px: how far the default camera sits from the z = 0 plane (where 3D layers look exactly 2D). */
export const baseFocal = (W: number, H: number) => Math.max(W, H) * 1.15;
/**
 * The camera, from a camera layer's pose: it looks at a point of interest (tx, ty: pan, z = 0) from `dist` away,
 * orbiting it (rotY), tilting over it (rotX) and rolling (rot); tz dollies in (+) or out (−); scale zooms the lens.
 */
export function cameraFrom(p: Pose | null, W: number, H: number): Camera {
  const F = baseFocal(W, H);
  if (!p) return { view: T4(0, 0, F), focal: F };
  const dist = Math.max(F * 0.04, F - p.tz);
  let v = T4(0, 0, dist);
  v = mul(v, RZ(-p.rot)); v = mul(v, RX(-p.rotX)); v = mul(v, RY(-p.rotY));
  v = mul(v, T4(-p.tx, p.ty, 0));
  return { view: v, focal: F * Math.max(0.05, p.scale) };
}

/** 3×3 (row-major) inverse. */
function inv3(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C || 1e-12;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

/**
 * The layer shader's matrix for a layer whose card has world matrix `world`: maps output px (centred, y up) to
 * homogeneous source uv. `cam` null = flat (no perspective: a 2D layer that is only parented).
 * Rx, Ry: the fitted picture size in px; ox, oy: uv of the card's centre (focus shift + 0.5).
 */
export function layerMatrix(world: M4, cam: Camera | null, Rx: number, Ry: number, ox: number, oy: number): Float32Array {
  let H: number[];
  if (cam) {
    const m = mul(cam.view, world); const f = cam.focal;
    H = [f * m[0], f * m[1], f * m[3], f * m[4], f * m[5], f * m[7], m[8], m[9], m[11]];
  } else {
    const m = world; H = [m[0], m[1], m[3], m[4], m[5], m[7], 0, 0, 1];
  }
  const Hi = inv3(H);
  // A · Hi with A = [[1/Rx, 0, ox], [0, 1/Ry, oy], [0, 0, 1]]
  const r0 = [Hi[0] / Rx + ox * Hi[6], Hi[1] / Rx + ox * Hi[7], Hi[2] / Rx + ox * Hi[8]];
  const r1 = [Hi[3] / Ry + oy * Hi[6], Hi[4] / Ry + oy * Hi[7], Hi[5] / Ry + oy * Hi[8]];
  const r2 = [Hi[6], Hi[7], Hi[8]];
  // w comes out ∝ 1 / depth of the point hit, so it's positive exactly where the card is in front of the camera
  // (the shader drops samples with w <= 0); column-major for GL
  return new Float32Array([r0[0], r1[0], r2[0], r0[1], r1[1], r2[1], r0[2], r1[2], r2[2]]);
}

/** How much a card faces the camera (1 = straight on, 0 = edge on): used to light turned cards. */
export function facing(world: M4, cam: Camera): number {
  const m = mul(cam.view, world); const nx = m[2], ny = m[6], nz = m[10];
  return Math.abs(nz) / (Math.hypot(nx, ny, nz) || 1);
}

/** Where output pixel (x, y) (centred, y up) lands in the layer's uv. */
export function applyM(M: Float32Array, x: number, y: number): [number, number, number] {
  const u = M[0] * x + M[3] * y + M[6], v = M[1] * x + M[4] * y + M[7], w = M[2] * x + M[5] * y + M[8];
  return [u / (w || 1e-9), v / (w || 1e-9), w];
}

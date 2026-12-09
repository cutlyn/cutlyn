// Ready-made camera moves for camera layers. Values are keyframes over the camera's length (0 = start, 1 = end).
// Units as the camera transform: x/y pan (frame fractions), z dolly in (frame heights), rotX tilt / rotY orbit /
// rotation roll (degrees), scale = lens zoom (a little over 1 so the frame edges stay hidden while it turns).
import type { Transform } from "../types";

export interface CameraMove {
  id: string; name: string; hint: string;
  /** property → [time fraction, value][] ; easing per key: "e" of the first key's move */
  keys: Partial<Record<keyof Transform, [number, number][]>>;
  ease?: string;
}

export const CAMERA_MOVES: CameraMove[] = [
  { id: "static", name: "Static", hint: "No move: set it up yourself with keyframes", keys: {} },
  { id: "orbit", name: "Orbit", hint: "Circles around the shot", keys: { rotY: [[0, -14], [1, 14]], scale: [[0, 1.18], [1, 1.18]] }, ease: "smooth" },
  { id: "orbitFast", name: "Whip Orbit", hint: "Fast swing round, then settles", keys: { rotY: [[0, 35], [1, 0]], scale: [[0, 1.3], [1, 1.15]] }, ease: "snap" },
  { id: "dollyIn", name: "Dolly In", hint: "Moves in toward the scene", keys: { z: [[0, 0], [1, 0.35]], scale: [[0, 1.1], [1, 1.1]] }, ease: "smooth" },
  { id: "dollyOut", name: "Dolly Out", hint: "Pulls back from the scene", keys: { z: [[0, 0.35], [1, 0]], scale: [[0, 1.1], [1, 1.1]] }, ease: "smooth" },
  { id: "crane", name: "Crane Up", hint: "Rises and looks down over the shot", keys: { rotX: [[0, 10], [1, -12]], y: [[0, 0.04], [1, -0.04]], scale: [[0, 1.2], [1, 1.2]] }, ease: "smooth" },
  { id: "swing", name: "Swing", hint: "Turns and rolls like a handheld swing", keys: { rotY: [[0, -18], [1, 12]], rotation: [[0, -4], [1, 3]], scale: [[0, 1.22], [1, 1.22]] }, ease: "smooth" },
  { id: "push3d", name: "3D Push", hint: "Dolly in while turning: the classic 3D edit move", keys: { z: [[0, 0], [1, 0.3]], rotY: [[0, -10], [1, 8]], rotX: [[0, 4], [1, -3]], scale: [[0, 1.15], [1, 1.15]] }, ease: "smooth" },
  { id: "vertigo", name: "Vertigo", hint: "Dolly zoom: moves in while zooming out, so the depth stretches (needs layers in front or behind)",
    keys: { z: [[0, 0], [0.5, 0.2], [1, 0.4]], scale: [[0, 1.1], [0.5, 0.91], [1, 0.72]] }, ease: "smooth" },
  { id: "spiral", name: "Spiral In", hint: "Rolls and turns as it moves in — big intro energy", keys: { z: [[0, -0.15], [1, 0.25]], rotation: [[0, -18], [1, 0]], rotY: [[0, 16], [1, -4]], scale: [[0, 1.55], [1, 1.15]] }, ease: "snap" },
  { id: "flyThrough", name: "Fly Through", hint: "Flies in from far back right into the scene", keys: { z: [[0, -0.6], [1, 0.3]], rotX: [[0, 8], [1, 0]], scale: [[0, 1.65], [1, 1.12]] }, ease: "smooth" },
  { id: "dropPunch", name: "Drop Punch", hint: "A hard 3D push on the drop that snaps to a stop", keys: { z: [[0, 0], [1, 0.28]], rotY: [[0, 8], [1, 0]], rotX: [[0, -5], [1, 0]], scale: [[0, 1.2], [1, 1.1]] }, ease: "snap" },
  { id: "handheld3d", name: "Handheld 3D", hint: "Slow floating handheld drift in 3D", keys: { rotY: [[0, -3], [0.25, 2], [0.5, -1], [0.75, 3], [1, -2]], rotX: [[0, 1.5], [0.33, -2], [0.66, 1], [1, -1.5]], rotation: [[0, -0.8], [0.5, 0.8], [1, -0.5]], scale: [[0, 1.14], [1, 1.14]] }, ease: "smooth" },
  { id: "dutch", name: "Dutch Tilt", hint: "Rolls into an uneasy tilted angle while easing in", keys: { rotation: [[0, 0], [1, -9]], z: [[0, 0], [1, 0.12]], scale: [[0, 1.12], [1, 1.25]] }, ease: "smooth" },
  { id: "tiltReveal", name: "Tilt Reveal", hint: "Starts tilted back, swings up to face the shot", keys: { rotX: [[0, -30], [1, 0]], z: [[0, -0.15], [1, 0]], scale: [[0, 1.5], [1, 1.1]] }, ease: "easeOut" },
];
export const findCameraMove = (id: string) => CAMERA_MOVES.find((m) => m.id === id);

/** Keyframes for a move over a clip `duration` long. */
export function cameraKeyframes(move: CameraMove, duration: number) {
  const out: Partial<Record<keyof Transform, { t: number; v: number; e?: string }[]>> = {};
  for (const [k, ks] of Object.entries(move.keys) as [keyof Transform, [number, number][]][]) {
    out[k] = ks.map(([f, v], i) => ({ t: f * duration, v, ...(i < ks.length - 1 && move.ease ? { e: move.ease } : {}) }));
  }
  return out;
}

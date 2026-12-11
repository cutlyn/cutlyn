import { MACHINE } from "../platform";
// The assistant's conversation and tool loop. Claude is called through the main process (window.cw.aiSend);
// tools run here, against the live project.
import { create } from "zustand";
import { useStore, uid } from "../state/store";
import { TOOLS, runTool, toolLabel, READ_ONLY_TOOLS, ToolError, aiRun, restoreProject } from "./tools";
import { snapshotVersion } from "../ui/Versions";
import { EDIT_CRAFT } from "./craft";
import type { Project } from "../types";

const SYSTEM = `You are the editing assistant built into Cutlyn, a ${MACHINE === "PC" ? "Windows" : "Mac"} video editor for short beat-synced edits (TikTok, Reels, Shorts, fan edits).
You can see and change the user's project with tools. When the user asks for a change, make it directly with the tools rather than describing how to do it by hand; only explain manual steps when no tool can do it.

How Cutlyn works:
- Times are seconds on the timeline. Clips sit on tracks: video tracks (videos, images; the top one draws on top), text tracks (text and shape layers), audio tracks (music, voice, sound effects).
- When the user gives a video link (YouTube etc.), use import_from_link; mode 'audio' for songs/sounds. When they want footage or a song they haven't got, find it with search_videos, then import_from_link.
- To stick text or stickers to something moving (lyrics on a chest, a label on a car): track_motion on the video clip, then follow_track (add_text for new text).
- To put text behind a person (the popular 'text behind subject' look), use cutout_subject on the video clip; to make a clip's background transparent use mode 'remove'. A track with in_front_of_text draws over the text tracks.
- Green screen: add_effect 'chromaKey' on a clip with a green (or blue: set its color param) background makes that background see-through, so the tracks below show; put the green-screen clip on a track above the footage.
- Auto-ducking: set_project auto_ducking true makes the music dip while voices are heard (movie dialogue in video clips, separated vocals, voice-overs). Use it when an edit mixes dialogue with a song. edit_clips audio_role fixes a clip that's guessed wrong.
- Blurry, low-resolution clips (360p-720p downloads) can be made sharper with upscale_clip (slow; only the clips that need it).
- To find a kind of shot ("an explosion", "rain on a window", "a close-up of a face") in the user's videos, use find_shot; look at its image before adding results. For a specific person use find_character instead.
- Shaky handheld footage: stabilize_clip (medium unless asked). Fast movement looks smoother with motion blur (set_project motion_blur, or per clip in edit_clips).
- Effects can be animated: set_keyframes with property 'effect:<n>:<setting>' (e.g. a blur that clears, a glow that pulses on the beat). To move/scale/effect several layers as one, group_clips them and work on the group.
- To find every shot of a person ("an edit of Thor", "more shots of her"), use find_character: list, look at the numbered faces image, pick the person, then add their shots.
- A clip's transition plays INTO that clip, across the cut before it.
- Transitions in the "Pro" category are the best-looking (zoom/spin/warp/blur/shake/flash stacks like Alight Motion packs); prefer them, using energy-3 ones (Rush Zoom, Drop Hit, Spin Zoom, Shake Hit, Fisheye Punch) on drops and big beats and softer ones (Soft Slide, Dream Zoom, Liquid Wave) on calm moments.
- Text position x/y is the centre of the text as a fraction of the frame (0.5, 0.5 is the middle; y 0.8 is near the bottom). Text size is in pixels for a 1080-wide frame (captions ~60-90, titles 110-200).
- Clip transform x/y are offsets as a fraction of the frame (0 = centred), scale is a multiplier, rotation is degrees.
- 3D like After Effects: any clip can be a 3D layer (edit_clips three_d, rot_x, rot_y, z). add_camera adds a camera layer whose move (orbit, dolly, tilt, zoom) is seen with real perspective by the 3D layers under it. Clips can be parented (edit_clips parent_id) so they move with another clip. set_keyframes animates any property, 3D ones included, with easing.
- Beat sync and beat effects use the beats of the "beat source" audio clip.
- Every edit you make goes into undo history, and the user can undo all of your changes at once.

Working style:
- Think before you act: work out what the user really wants (the feeling, not just the words), then plan the steps. For a big request, picture the finished edit beat by beat before touching the timeline.
- Call get_project first to get real clip ids, and list_presets before using preset ids you haven't seen. Never invent ids.
- You can see the edit: look_at_frame (one frame), look_at_frames (a contact sheet of several moments), review_edit (full critique with frames). Check visual results whenever looks matter (text placement, colors, effects), and always before finishing a big edit.
- Prefer small, targeted edits. Don't delete or replace the user's clips unless they asked for it; if a request is destructive or very ambiguous, ask one short question first.
- Verify, don't assume: after anything visual (3D, camera moves, text, effects, grades) look at the result with look_at_frame / look_at_frames at the key moments and fix what looks wrong before you reply.
- If a tool fails, read the error, fix the input and try again (or take another route); don't give up after one failure and don't repeat the same failing call.
- Remember the user: when they state a lasting preference (their signature/watermark, favourite fonts or colours, a style they like, something they never want), save it with remember (one short note each) and say so in a few words. Use their saved notes to fill in anything they leave unsaid.
- If an edit you just made looks wrong and is simpler to take back than to fix, use undo_my_changes, then try again differently.
- When you're done, reply in 1-3 short sentences saying what you changed (plain language, no ids). If asked for advice or ideas, answer briefly and concretely, and offer to apply them.`;

/** The system prompt: how Cutlyn works, edit craft, and what it has learned about this user. */
function systemPrompt() {
  const notes = A().config?.notes || [];
  return SYSTEM + "\n" + EDIT_CRAFT + (notes.length
    ? `\n\nWhat you know about this user (saved from earlier chats with remember; follow these unless they ask otherwise, and use forget if one turns out wrong):\n${notes.map((n, i) => `${i + 1}. ${n}`).join("\n")}`
    : "\n\nYou have no saved notes about this user yet. When they tell you a lasting preference (signature text, fonts, colours, style, dislikes), save it with remember.");
}

export type ChatItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; text: string }
  | { kind: "tool"; id: string; label: string; ok: boolean; error?: string }
  | { kind: "error"; id: string; text: string }
  | { kind: "undo"; id: string; snapshot: Project; done?: boolean; changes: number };

interface AiState {
  items: ChatItem[]; history: any[]; busy: boolean; requestId: string | null;
  /** what Claude is doing right now: thinking, writing (the words so far) or preparing an action */
  live: { phase: "thinking" | "writing" | "tool"; text: string; tool?: string } | null;
  config: CwAiConfig | null; settingsOpen: boolean;
}
export const useAssistant = create<AiState>(() => ({ items: [], history: [], busy: false, requestId: null, live: null, config: null, settingsOpen: false }));
const A = () => useAssistant.getState();
// live progress of the current reply, streamed from the main process
let listening = false;
function listen() {
  if (listening || !window.cw?.onAiDelta) return; listening = true;
  window.cw.onAiDelta(({ id, kind, text }) => {
    if (id !== A().requestId) return;
    useAssistant.setState((s) => ({ live: kind === "text" ? { phase: "writing", text: (s.live?.phase === "writing" ? s.live.text : "") + text }
      : kind === "thinking" ? { phase: "thinking", text: "" } : { phase: "tool", text: "", tool: text } }));
  });
}
const push = (it: ChatItem) => useAssistant.setState((s) => ({ items: [...s.items, it] }));

export async function loadAiConfig() {
  try { const config = await window.cw.aiConfig(); useAssistant.setState({ config, settingsOpen: A().settingsOpen || !config.hasKey }); }
  catch { /* main process without AI support */ }
}

/** A short note on what the user is looking at, sent with each message. */
function editorContext() {
  const s = useStore.getState(); const p = s.project;
  const sel = p.clips.filter((c) => s.selection.includes(c.id)).map((c) => `${c.id} (${c.kind}${c.text ? ` "${c.text.content.slice(0, 30)}"` : c.label ? ` ${c.label.slice(0, 30)}` : ""})`);
  const dur = p.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  const cams = p.clips.filter((c) => c.kind === "camera").length, d3 = p.clips.filter((c) => c.threeD).length;
  return `[Editor: ${p.width}x${p.height} ${p.fps}fps, ${dur.toFixed(1)}s long; playhead ${s.playhead.toFixed(2)}s; ${sel.length ? `selected: ${sel.join(", ")}` : "nothing selected"}; ${p.clips.length} clips, ${p.media.length} media files${p.beatSourceClipId ? "" : ", no beat source yet"}${cams || d3 ? `; ${cams} camera layer(s), ${d3} 3D layer(s)` : ""}]`;
}

export function stopAssistant() {
  const id = A().requestId; if (id) window.cw.aiAbort(id).catch(() => {});
  useAssistant.setState({ busy: false, requestId: null, live: null });
}

export function clearChat() { if (A().busy) stopAssistant(); useAssistant.setState({ items: [], history: [] }); }

export async function sendToAssistant(text: string) {
  text = text.trim(); if (!text || A().busy) return;
  const cfg = A().config; if (!cfg?.hasKey) { useAssistant.setState({ settingsOpen: true }); return; }
  push({ kind: "user", id: uid("u"), text });
  const history = [...A().history, { role: "user", content: [{ type: "text", text: `${text}\n\n${editorContext()}` }] }];
  useAssistant.setState({ history, busy: true });
  const before = useStore.getState().project; let changes = 0; let snapshotted = false;
  aiRun.stack = []; aiRun.notesChanged = null;

  try {
    for (let step = 0; step < 70; step++) {
      listen();
      const requestId = uid("r"); useAssistant.setState({ requestId, live: { phase: "thinking", text: "" } });
      const res = await window.cw.aiSend({ id: requestId, system: systemPrompt(), tools: TOOLS, messages: A().history });
      useAssistant.setState({ live: null });
      if (res.aborted || A().requestId !== requestId) return;
      // keep the assistant turn exactly as returned (thinking blocks must go back unchanged)
      useAssistant.setState((s) => ({ history: [...s.history, { role: "assistant", content: res.content }] }));
      const said = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
      if (said) push({ kind: "assistant", id: uid("a"), text: said });

      if (res.stop_reason === "refusal") { push({ kind: "error", id: uid("e"), text: "Claude declined this request." + (res.stop_details?.explanation ? " " + res.stop_details.explanation : "") }); break; }
      const calls = res.content.filter((b: any) => b.type === "tool_use");
      if (res.stop_reason !== "tool_use" || !calls.length) {
        if (res.stop_reason === "max_tokens") push({ kind: "error", id: uid("e"), text: "The reply was cut off. Ask again with a smaller request." });
        break;
      }
      // a restore point before the first change of this request
      if (!snapshotted && calls.some((c: any) => !READ_ONLY_TOOLS.has(c.name))) { snapshotted = true; await snapshotVersion("Before AI edit"); }
      const results: any[] = [];
      for (const call of calls) {
        try {
          // tool inputs arrive streamed: make sure each one came through whole before acting on it
          if (!call.input || typeof call.input !== "object" || Array.isArray(call.input)) throw new ToolError("INVALID_JSON: the tool input didn't arrive complete. Send the call again.");
          const was = useStore.getState().project;
          useAssistant.setState({ live: { phase: "tool", text: "", tool: toolLabel(call.name, call.input) } });
          const out = await runTool(call.name, call.input);
          if (!READ_ONLY_TOOLS.has(call.name) && useStore.getState().project !== was) { changes++; aiRun.stack.push(was); }
          if (aiRun.notesChanged) { useAssistant.setState({ config: aiRun.notesChanged }); aiRun.notesChanged = null; }
          push({ kind: "tool", id: uid("t"), label: toolLabel(call.name, call.input), ok: true });
          results.push({ type: "tool_result", tool_use_id: call.id, content: out.image
            ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: out.image } }, { type: "text", text: out.text }]
            : out.text });
        } catch (e: any) {
          const msg = e instanceof ToolError ? e.message : `Unexpected error: ${e?.message || e}`;
          push({ kind: "tool", id: uid("t"), label: toolLabel(call.name, call.input), ok: false, error: msg });
          results.push({ type: "tool_result", tool_use_id: call.id, content: msg, is_error: true });
        }
      }
      useAssistant.setState((s) => ({ history: [...s.history, { role: "user", content: results }] }));
      if (A().requestId !== requestId) return; // stopped while tools ran
    }
  } catch (e: any) {
    push({ kind: "error", id: uid("e"), text: String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, "") });
    // drop the unanswered user turn so the conversation stays valid for the next message
    const h = A().history; const last = h[h.length - 1];
    if (last?.role === "user" && !last.content.some((b: any) => b.type === "tool_result")) useAssistant.setState({ history: h.slice(0, -1) });
    else if (last?.role === "user") useAssistant.setState({ history: [...h, { role: "assistant", content: [{ type: "text", text: "(stopped because of an error)" }] }] });
  } finally {
    if (useStore.getState().project !== before && changes) push({ kind: "undo", id: uid("z"), snapshot: before, changes });
    useAssistant.setState({ busy: false, requestId: null, live: null });
  }
}

/** Put the project back the way it was before an assistant request (itself undoable with ⌘Z). */
export function undoAssistant(itemId: string) {
  const it = A().items.find((x) => x.id === itemId); if (!it || it.kind !== "undo" || it.done) return;
  restoreProject(it.snapshot);
  useStore.getState().set({ selection: [] });
  useAssistant.setState((s) => ({ items: s.items.map((x) => (x.id === itemId ? { ...x, done: true } as ChatItem : x)) }));
  useStore.getState().notify("Undid the assistant's changes", "ok");
}

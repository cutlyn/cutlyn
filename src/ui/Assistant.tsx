import { useEffect, useRef, useState } from "react";
import { Sparkles, Send, Square, Settings, X, Check, AlertCircle, Undo2, Trash2, KeyRound, Loader2, Brain } from "lucide-react";
import { useStore } from "../state/store";
import { useAssistant, sendToAssistant, stopAssistant, clearChat, undoAssistant, loadAiConfig } from "../ai/assistant";

const IDEAS = [
  "Add a bold title at the start that says the name of the edit",
  "Sync my cuts to the beat and add a quick transition on every cut",
  "Make the whole video look more cinematic",
  "Review my edit and fix what looks off",
  "What would make this edit hit harder?",
  "Find every shot of the main character and add them",
  "Lower the music while people are talking",
  "Remove the green background from the selected clip",
];

/** What the assistant is doing right now: its words as they're written, or what it's thinking about / doing. */
function Live() {
  const live = useAssistant((s) => s.live);
  if (live?.phase === "writing" && live.text.trim()) return <div className="ai-msg bot live">{live.text}<span className="ai-caret" /></div>;
  return <div className="ai-working"><Loader2 size={13} className="spin" />{live?.phase === "tool" ? `${live.tool || "Working"}…` : live?.phase === "thinking" ? "Thinking…" : "Working…"}</div>;
}

export function AssistantPanel() {
  const items = useAssistant((s) => s.items); const busy = useAssistant((s) => s.busy);
  const config = useAssistant((s) => s.config); const settingsOpen = useAssistant((s) => s.settingsOpen);
  const [text, setText] = useState("");
  const scroller = useRef<HTMLDivElement>(null); const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { loadAiConfig(); }, []);
  const liveLen = useAssistant((s) => s.live?.text.length || 0);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [items.length, busy, Math.floor(liveLen / 80)]);
  useEffect(() => { if (config?.hasKey && !settingsOpen) input.current?.focus(); }, [config?.hasKey, settingsOpen]);

  const send = (t = text) => { if (!t.trim() || busy) return; setText(""); sendToAssistant(t); };
  const model = config?.models.find((m) => m.id === config.model);

  return (
    <aside className="assistant">
      <div className="ai-head">
        <Sparkles size={15} color="var(--accent2)" /><b>Assistant</b>
        {model && <span className="hint ai-model">{model.name.replace("Claude ", "")}</span>}
        <div className="spacer" />
        {items.length > 0 && <button className="icon-btn sm" title="New chat" onClick={clearChat}><Trash2 size={14} /></button>}
        <button className={"icon-btn sm" + (settingsOpen ? " on" : "")} title="Assistant settings" onClick={() => useAssistant.setState({ settingsOpen: !settingsOpen })}><Settings size={14} /></button>
        <button className="icon-btn sm" title="Close (⌘K)" onClick={() => useStore.setState({ assistantOpen: false })}><X size={14} /></button>
      </div>

      {settingsOpen && config && <AiSettings />}

      <div className="ai-log" ref={scroller}>
        {!items.length && (
          <div className="ai-empty">
            <p className="hint">Ask for help or tell me what to change, like “put a caption under every clip” or “make the drop hit harder”. I edit your project directly, and you can undo everything I did in one click.</p>
            {config?.hasKey && IDEAS.map((i) => <button key={i} className="ai-idea" onClick={() => send(i)}>{i}</button>)}
          </div>
        )}
        {items.map((it) => {
          switch (it.kind) {
            case "user": return <div key={it.id} className="ai-msg user">{it.text}</div>;
            case "assistant": return <div key={it.id} className="ai-msg bot">{it.text}</div>;
            case "tool": return <div key={it.id} className={"ai-tool" + (it.ok ? "" : " bad")} title={it.error}>{it.ok ? <Check size={12} /> : <AlertCircle size={12} />}{it.label}{!it.ok && <span className="hint"> — {it.error}</span>}</div>;
            case "error": return <div key={it.id} className="ai-error"><AlertCircle size={14} />{it.text}</div>;
            case "undo": return (
              <div key={it.id} className="ai-undo">
                {it.done ? <span className="hint">Changes undone</span> : <button className="btn sm" onClick={() => undoAssistant(it.id)}><Undo2 size={13} />Undo these {it.changes} change{it.changes === 1 ? "" : "s"}</button>}
              </div>
            );
          }
        })}
        {busy && <Live />}
      </div>

      <div className="ai-input">
        <textarea ref={input} rows={2} value={text} placeholder={config?.hasKey ? "Ask or tell the assistant what to do…" : "Add your API key in settings to start"}
          disabled={!config?.hasKey}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        {busy
          ? <button className="icon-btn" title="Stop" onClick={stopAssistant}><Square size={15} /></button>
          : <button className="icon-btn" title="Send (Return)" disabled={!text.trim() || !config?.hasKey} onClick={() => send()}><Send size={15} /></button>}
      </div>
    </aside>
  );
}

function AiSettings() {
  const config = useAssistant((s) => s.config)!;
  const [key, setKey] = useState(""); const [err, setErr] = useState<string | null>(null); const [saving, setSaving] = useState(false);
  const saveKey = async () => {
    setErr(null); setSaving(true);
    try { const c = await window.cw.aiSetKey(key); setKey(""); useAssistant.setState({ config: c, settingsOpen: false }); }
    catch (e: any) { setErr(String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, "")); }
    finally { setSaving(false); }
  };
  return (
    <div className="ai-settings">
      <div className="h"><span className="flex"><KeyRound size={13} />Anthropic API key</span></div>
      {config.hasKey
        ? <div className="row"><span className="hint grow">Saved ({config.keyHint}), stored encrypted on this Mac.</span><button className="btn sm" onClick={async () => useAssistant.setState({ config: await window.cw.aiClearKey() })}>Remove</button></div>
        : <div className="ai-intro">
            <p><b>The assistant is optional.</b> Everything else in Cutlyn (beat sync, lyric cuts, music effects, colour match, captions, voice separation) works without it.</p>
            <p className="hint">It edits for you when you ask in plain words ("cut this to the beat", "make the intro hit harder"). It runs on Claude, Anthropic's AI, with your own key, so it's paid by you directly: usually a few cents per edit, and you can set a spending limit.</p>
            <ol className="hint">
              <li>Make an account at <a href="#" onClick={(e) => { e.preventDefault(); window.cw.openUrl("https://console.anthropic.com/settings/keys"); }}>console.anthropic.com</a> and add a little credit.</li>
              <li>Create an API key and paste it below.</li>
            </ol>
            <p className="hint">The key is stored encrypted on this Mac and only ever sent to Anthropic.</p>
          </div>}
      <div className="row">
        <input className="input" type="password" placeholder={config.hasKey ? "Replace with a new key…" : "sk-ant-…"} value={key} onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && key.trim()) saveKey(); }} />
        <button className="btn sm primary" disabled={!key.trim() || saving} onClick={saveKey}>Save</button>
      </div>
      {err && <p className="hint" style={{ color: "var(--err)" }}>{err}</p>}
      <div className="h mt12"><span className="flex"><Sparkles size={13} />Model</span></div>
      {config.models.map((m) => (
        <label key={m.id} className={"ai-model-opt" + (config.model === m.id ? " on" : "")}>
          <input type="radio" name="ai-model" checked={config.model === m.id} onChange={async () => useAssistant.setState({ config: await window.cw.aiSetModel(m.id) })} />
          <div><div>{m.name}</div><div className="hint">{m.hint}</div></div>
        </label>
      ))}
      <div className="h mt12"><span className="flex"><Brain size={13} />What it remembers about you</span></div>
      {config.notes?.length ? config.notes.map((n, i) => (
        <div key={i} className="row ai-note"><span className="grow">{n}</span>
          <button className="icon-btn sm" title="Forget this" onClick={async () => useAssistant.setState({ config: await window.cw.aiSetNotes(config.notes!.filter((_, j) => j !== i)) })}><X size={12} /></button></div>
      )) : <p className="hint">Nothing yet. Tell it your signature, favourite fonts or style ("I always sign my edits @name", "I hate glitch effects") and it will remember for every edit.</p>}
    </div>
  );
}

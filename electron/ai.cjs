// AI assistant: the Claude API is called from the main process so the API key never reaches the page.
// The key is stored encrypted (macOS Keychain-backed safeStorage) in userData/ai.json.
const fs = require("fs");
const path = require("path");
const SDK = require("@anthropic-ai/sdk");
const Anthropic = SDK.default || SDK;

const MODELS = [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", hint: "Recommended — great at big multi-step edits" },
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", hint: "Most capable — for the hardest edits (slower, costs more)" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", hint: "Fast and capable" },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", hint: "Fastest and cheapest — quick tweaks" },
];
const DEFAULT_MODEL = "claude-opus-5-5";

function registerAiIpc({ ipcMain, app, safeStorage }) {
  const file = () => path.join(app.getPath("userData"), "ai.json");
  const read = () => { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return {}; } };
  const write = (cfg) => fs.writeFileSync(file(), JSON.stringify(cfg), { mode: 0o600 });
  const getKey = () => {
    const cfg = read(); if (!cfg.key) return null;
    try { return cfg.enc ? safeStorage.decryptString(Buffer.from(cfg.key, "base64")) : Buffer.from(cfg.key, "base64").toString("utf8"); }
    catch { return null; }
  };
  const publicConfig = () => {
    const cfg = read(); const key = getKey();
    return { hasKey: !!key, keyHint: key ? "…" + key.slice(-4) : null, model: MODELS.some((m) => m.id === cfg.model) ? cfg.model : DEFAULT_MODEL, models: MODELS, notes: Array.isArray(cfg.notes) ? cfg.notes : [] };
  };

  ipcMain.handle("ai:config", () => publicConfig());
  ipcMain.handle("ai:setKey", (_e, key) => {
    key = String(key || "").trim();
    if (!key) throw new Error("Paste an API key first");
    const cfg = read(); const enc = safeStorage.isEncryptionAvailable();
    cfg.key = enc ? safeStorage.encryptString(key).toString("base64") : Buffer.from(key, "utf8").toString("base64"); cfg.enc = enc;
    write(cfg); return publicConfig();
  });
  ipcMain.handle("ai:clearKey", () => { const cfg = read(); delete cfg.key; delete cfg.enc; write(cfg); return publicConfig(); });
  ipcMain.handle("ai:setModel", (_e, model) => { const cfg = read(); if (MODELS.some((m) => m.id === model)) cfg.model = model; write(cfg); return publicConfig(); });

  // what the assistant has learned about the user's style (it adds notes with its remember tool; the user can delete them)
  ipcMain.handle("ai:setNotes", (_e, notes) => {
    const cfg = read(); cfg.notes = (Array.isArray(notes) ? notes : []).map((n) => String(n).trim().slice(0, 300)).filter(Boolean).slice(-40);
    write(cfg); return publicConfig();
  });

  const running = new Map(); // request id → AbortController
  ipcMain.handle("ai:abort", (_e, id) => { running.get(id)?.abort(); running.delete(id); return true; });

  ipcMain.handle("ai:send", async (e, { id, system, tools, messages }) => {
    const key = getKey(); if (!key) throw new Error("Add your Anthropic API key in the assistant's settings first.");
    const model = publicConfig().model;
    const client = new Anthropic({ apiKey: key, maxRetries: 2 });
    const ctl = new AbortController(); running.set(id, ctl);
    // Opus and Sonnet re-run a declined request on a suitable model by themselves; the others don't use the server-side fallback.
    const fallback = model === "claude-opus-5-5" || model === "claude-sonnet-5-5";
    try {
      // streamed, so the chat shows Claude's words as they're written (and long replies don't time out)
      const live = (kind, text = "") => { try { if (!e.sender.isDestroyed()) e.sender.send("ai:delta", { id, kind, text }); } catch {} };
      let thinking = false;
      const stream = client.beta.messages.stream({
        model, max_tokens: 16000,
        ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
        // it thinks before acting (adaptive: as much as the step needs); the big models work harder on each step
        thinking: { type: "adaptive" },
        output_config: { effort: model === "claude-haiku-5-5" ? "medium" : "high" },
        cache_control: { type: "ephemeral" },
        system, messages,
        // tool inputs stream as they're written; the page checks each one before running it
        tools: tools.map((t) => ({ ...t, eager_input_streaming: true })),
      }, { signal: ctl.signal, timeout: 5 * 60 * 1000 });
      stream.on("thinking", () => { if (!thinking) { thinking = true; live("thinking"); } });
      stream.on("text", (d) => { thinking = false; live("text", d); });
      stream.on("contentBlock", (b) => { if (b.type === "tool_use") live("tool", b.name); });
      const res = await stream.finalMessage();
      return { content: res.content, stop_reason: res.stop_reason, stop_details: res.stop_details || null, model: res.model, usage: res.usage };
    } catch (err) {
      if (ctl.signal.aborted) return { aborted: true };
      throw new Error(friendly(err));
    } finally { running.delete(id); }
  });
}

function friendly(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Your API key was rejected. Check it in the assistant's settings (gear icon).";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key doesn't have access to that model. Try another model in settings.";
  if (err instanceof Anthropic.RateLimitError) return "Too many requests right now (rate limit). Wait a moment and try again.";
  if (err instanceof Anthropic.BadRequestError) {
    const m = String(err.message || "");
    if (/credit balance/i.test(m)) return "Your Anthropic account is out of credits. Add credits at console.anthropic.com and try again.";
    return "The request was rejected: " + m.replace(/^\d+\s*/, "").slice(0, 300);
  }
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach the Claude API. Check your internet connection.";
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status || ""}: ${String(err.message || "").slice(0, 300)}`;
  return String(err && err.message || err);
}

module.exports = { registerAiIpc };

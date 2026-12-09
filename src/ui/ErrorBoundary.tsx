// Keeps one broken panel from taking down the whole editor: it shows what went wrong with a way out, and logs it.
import { Component, type ReactNode } from "react";
import { useStore } from "../state/store";

export function logError(where: string, err: unknown) {
  const e = err as any;
  const msg = `${where}: ${e?.message || String(err)}${e?.stack ? "\n" + String(e.stack).split("\n").slice(1, 6).join("\n") : ""}`;
  try { window.cw?.logError?.(msg); } catch { /* logging must never throw */ }
}

export class Guard extends Component<{ name: string; children: ReactNode; compact?: boolean }, { err: Error | null; n: number }> {
  state = { err: null as Error | null, n: 0 };
  static getDerivedStateFromError(err: Error) { return { err }; }
  componentDidCatch(err: Error) { logError(`panel ${this.props.name}`, err); }
  render() {
    if (!this.state.err) return <div key={this.state.n} style={{ display: "contents" }}>{this.props.children}</div>;
    const retry = () => this.setState((s) => ({ err: null, n: s.n + 1 }));
    return (
      <div className="guard">
        <b>The {this.props.name} hit a problem</b>
        <p className="hint">Your project is safe. {this.props.compact ? "" : "This usually comes from the last change."}</p>
        <code>{this.state.err.message.slice(0, 160)}</code>
        <div className="flex" style={{ gap: 6, marginTop: 10 }}>
          <button className="btn sm" onClick={retry}>Try again</button>
          <button className="btn sm" onClick={() => { useStore.getState().undo(); retry(); }}>Undo last change</button>
        </div>
      </div>
    );
  }
}

import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import type { AnsiColor } from "./ansi";
import type { Terminal } from "../shared/contracts";

export type Theme = PluginHostProps["theme"];

export const MONO = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
});

export function formatDuration(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h${m.toString().padStart(2, "0")}m`;
  if (m > 0) return `${m}m${s.toString().padStart(2, "0")}s`;
  return `${s}s`;
}

export function elapsed(t: Terminal, now: number) {
  return formatDuration((t.settledAt ?? now) - t.createdAt);
}

export function exitLabel(t: Terminal) {
  if (t.status === "running") return "running";
  if (t.signal) return t.signal;
  if (t.exitCode !== undefined) return `exit ${t.exitCode}`;
  return t.status;
}

export function statusColor(t: Terminal, theme: Theme) {
  switch (t.status) {
    case "running":
      return theme.colors.statusWarning;
    case "done":
      return theme.colors.statusSuccess;
    case "failed":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function ansiColor(color: AnsiColor | undefined, theme: Theme): string | undefined {
  if (!color) return undefined;
  if (color.startsWith("#")) return color;
  switch (color) {
    case "red":
      return theme.colors.statusDanger;
    case "green":
      return theme.colors.statusSuccess;
    case "yellow":
      return theme.colors.statusWarning;
    case "blue":
    case "magenta":
    case "cyan":
      return theme.colors.accent;
    case "gray":
    case "black":
      return theme.colors.foregroundMuted;
    default:
      return undefined;
  }
}

/** Re-render every `ms` while `active`. Returns the current time. */
export function useNow(active: boolean, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [active, ms]);
  return active ? now : Date.now();
}

/** Two-tap confirmation: first press arms for 3s, second press confirms. */
export function useConfirm() {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(null), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  return {
    armed,
    press(id: string, action: () => void) {
      if (armed === id) {
        setArmed(null);
        action();
      } else setArmed(id);
    },
  };
}

export const TERMINALS_PANEL = "terminals";
export const SUBAGENTS_PANEL = "subagents";

/** Panel selection requested from outside the panel (pill, slash command, other panel). */
const pendingSelection = new Map<string, string>();

export function requestSelection(panel: string, agentId: string, key: string) {
  pendingSelection.set(`${panel}:${agentId}`, key);
}

export function takeSelection(panel: string, agentId: string) {
  const id = `${panel}:${agentId}`;
  const key = pendingSelection.get(id);
  pendingSelection.delete(id);
  return key;
}

export function percent(part?: number, whole?: number) {
  if (!part || !whole) return undefined;
  return `${Math.round((part / whole) * 100)}%`;
}

export function formatTokens(n?: number) {
  if (n === undefined) return undefined;
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n);
}

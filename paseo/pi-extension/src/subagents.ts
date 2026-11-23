/** Subagents side of the hub: wire conversion and transcript following. */

import {
  listLiveSources,
  type LiveSource,
} from "../../../extensions/shared/live-registry.ts";
import type {
  SubagentWire,
  TranscriptEvent,
  TranscriptItemWire,
  TranscriptLiveWire,
} from "./protocol.ts";

// --- Structural view of the subagents extension's live API ---------------------

type TranscriptItemLike = TranscriptItemWire;

export interface SubagentLike {
  readonly id: string;
  readonly origin: "model" | "btw";
  readonly backend: string;
  readonly title: string;
  readonly prompt: string;
  readonly cwd: string;
  readonly status: SubagentWire["status"];
  readonly createdAt: number;
  readonly settledAt?: number;
  readonly errorText?: string;
  readonly meta: { readonly modelLabel?: string; readonly sessionFilePath?: string };
  readonly usage: { readonly tokens?: number; readonly contextWindow?: number };
  readonly transcript: ReadonlyArray<TranscriptItemLike>;
  readonly liveAssistant?: { readonly text: string; readonly thinking: string };
  readonly liveTools: TranscriptLiveWire["liveTools"];
  readonly queued: TranscriptLiveWire["queued"];
  readonly turns: number;
}

export interface SubagentsLiveLike {
  list(): ReadonlyArray<SubagentLike>;
  get(id: string): SubagentLike | undefined;
  subscribe(listener: () => void): () => void;
  requestSend(id: string, text: string): void;
  requestAbort(id: string): void;
  startByTheWay(prompt: string): Promise<string>;
}

export const SUBAGENTS_KIND = "subagents";
export type SubagentsSource = LiveSource<SubagentsLiveLike>;

export function subagentSources(): SubagentsSource[] {
  return listLiveSources<SubagentsLiveLike>(SUBAGENTS_KIND);
}

const MAX_PROMPT = 2000;
const MAX_TEXT = 64 * 1024;
const INITIAL_ITEMS = 200;

function bound(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function oneLine(text: string, max = 140) {
  return bound(text.replace(/\s+/g, " ").trim(), max);
}

function activityOf(snap: SubagentLike): string | undefined {
  if (snap.status !== "running") return undefined;
  const tool = snap.liveTools.findLast((t) => !t.done);
  if (tool) return oneLine(`${tool.name} ${tool.argsPreview ?? ""}`);
  const text = snap.liveAssistant?.text.trim();
  if (text) return oneLine(text.slice(-400));
  if (snap.liveAssistant?.thinking.trim()) return "thinking…";
  return undefined;
}

export function subagentToWire(sessionId: string, snap: SubagentLike): SubagentWire {
  return {
    key: `${sessionId}/${snap.id}`,
    id: snap.id,
    sessionId,
    origin: snap.origin,
    backend: snap.backend,
    title: snap.title,
    prompt: bound(snap.prompt, MAX_PROMPT),
    cwd: snap.cwd,
    status: snap.status,
    createdAt: snap.createdAt,
    settledAt: snap.settledAt,
    errorText: snap.errorText,
    modelLabel: snap.meta.modelLabel,
    tokens: snap.usage.tokens,
    contextWindow: snap.usage.contextWindow,
    turns: snap.turns,
    queued: snap.queued.length,
    activity: activityOf(snap),
  };
}

export function resolveSubagent(key: string) {
  const slash = key.lastIndexOf("/");
  if (slash <= 0) return undefined;
  const sessionId = key.slice(0, slash);
  const id = key.slice(slash + 1);
  const source = subagentSources().find((s) => s.sessionId === sessionId);
  const snap = source?.value.get(id);
  return source && snap ? { source, snap, id } : undefined;
}

/** pi session file → owning subagent, to label child terminal groups. */
export function subagentsBySessionFile() {
  const map = new Map<string, { key: string; title: string }>();
  for (const source of subagentSources()) {
    for (const snap of source.value.list()) {
      const file = snap.meta.sessionFilePath;
      if (file) map.set(file, { key: `${source.sessionId}/${snap.id}`, title: snap.title });
    }
  }
  return map;
}

// --- Transcript follow ------------------------------------------------------------

function itemToWire(item: TranscriptItemLike): TranscriptItemWire {
  switch (item.kind) {
    case "user":
      return { kind: "user", text: bound(item.text, MAX_TEXT) };
    case "toolResult":
      return {
        kind: "toolResult",
        toolId: item.toolId,
        name: item.name,
        isError: item.isError,
        outputPreview: item.outputPreview,
      };
    case "assistant":
      return {
        kind: "assistant",
        parts: item.parts.map((part) =>
          part.type === "toolCall"
            ? { type: "toolCall", toolId: part.toolId, name: part.name, argsPreview: part.argsPreview }
            : part.type === "thinking"
              ? { type: "thinking", text: bound(part.text, MAX_TEXT), redacted: part.redacted }
              : { type: "text", text: bound(part.text, MAX_TEXT) },
        ),
      };
  }
}

function liveOf(snap: SubagentLike): TranscriptLiveWire {
  return {
    status: snap.status,
    errorText: snap.errorText,
    liveAssistant: snap.liveAssistant
      ? {
          text: bound(snap.liveAssistant.text, MAX_TEXT),
          thinking: bound(snap.liveAssistant.thinking, MAX_TEXT),
        }
      : undefined,
    liveTools: snap.liveTools.map((t) => ({ ...t })),
    queued: snap.queued.map((q) => ({ text: bound(q.text, 4000), kind: q.kind })),
  };
}

/**
 * Tracks what one follower has seen. The transcript is append-only except for
 * head trimming, so items are matched by object identity: everything after the
 * last sent item is new; if that item is gone, start over.
 */
export class TranscriptCursor {
  private lastSent: TranscriptItemLike | undefined;
  private started = false;
  private lastLiveJson = "";

  /** Next event, or undefined when nothing changed. */
  next(snap: SubagentLike): TranscriptEvent | undefined {
    const items = snap.transcript;
    let reset = !this.started;
    let from = 0;
    if (!reset) {
      if (this.lastSent) {
        const index = items.lastIndexOf(this.lastSent);
        if (index < 0) reset = true;
        else from = index + 1;
      } else from = 0;
    }
    let omitted = false;
    if (reset) {
      from = Math.max(0, items.length - INITIAL_ITEMS);
      omitted = from > 0;
    }
    const fresh = items.slice(from);
    const live = liveOf(snap);
    const liveJson = JSON.stringify(live);
    if (!reset && fresh.length === 0 && liveJson === this.lastLiveJson) return undefined;
    this.started = true;
    this.lastLiveJson = liveJson;
    if (fresh.length > 0) this.lastSent = fresh[fresh.length - 1];
    else if (reset) this.lastSent = undefined;
    return { reset, omitted, items: fresh.map(itemToWire), live };
  }
}

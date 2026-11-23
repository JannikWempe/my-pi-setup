/**
 * Wire protocol between the pi-side bridge and the Paseo plugin server.
 * Mirrored (as zod schemas) in paseo/plugin/shared/wire.ts; bump PROTOCOL on
 * any incompatible change and keep both sides in sync.
 *
 * Transport: one JSON object per line over a Unix socket at
 * ~/.pi/agent/run/paseo/<PASEO_AGENT_ID>.sock.
 *
 * server → client, first line:  {type:"hello", protocol, agentId, workspaceId?, pid, cwd}
 * client → server:              {type:"request", id, method, params}
 * server → client:              {type:"response", id, result} | {type:"response", id, error}
 * server → client (pushed):     {type:"event", event:"state", state}
 *                               {type:"event", event:"output", followId, chunk}
 *
 * Methods:
 *   state                         → State
 *   watch                         → State; then "state" events on every change
 *   read {key, stream, endByte?, maxBytes} → Chunk
 *   follow {followId, key, stream, fromByte} → {ok}; then "output" events
 *   unfollow {followId}           → {ok}
 *   kill {key}                    → {ok}
 */

export const PROTOCOL = 2;

export type Stream = "stdout" | "stderr";

export interface StreamInfoWire {
  totalBytes: number;
  truncatedBytes: number;
  spillPath?: string;
}

export interface TerminalWire {
  /** Unique across sessions: `${sessionId}/${id}`. */
  key: string;
  id: string;
  sessionId: string;
  title: string;
  command: string;
  cwd: string;
  pid?: number;
  status: "running" | "done" | "failed" | "killed";
  createdAt: number;
  settledAt?: number;
  exitCode?: number;
  signal?: string;
  errorText?: string;
  stdout: StreamInfoWire;
  stderr: StreamInfoWire;
}

export interface SessionWire {
  sessionId: string;
  /** For subagent sessions whose owning subagent is known. */
  subagentKey?: string;
  /** "main" = the session Paseo drives; "subagent" = in-process child. */
  kind: "main" | "subagent";
  label: string;
  cwd: string;
}

export interface State {
  sessions: SessionWire[];
  terminals: TerminalWire[];
  subagents: SubagentWire[];
}

/** Byte range [startByte, endByte) of one stream, decoded as UTF-8. */
export interface Chunk {
  startByte: number;
  endByte: number;
  text: string;
  /** Bytes before startByte exist but are no longer readable. */
  lostBefore: boolean;
}

// --- Subagents ------------------------------------------------------------------
//
// Additional methods:
//   subagents.follow {followId, key} → {ok}; then "transcript" events
//   subagents.send {key, text}       → {ok}   (steer if running, else follow-up)
//   subagents.abort {key}            → {ok}
//   subagents.btw {prompt}           → {key}  (main session "by the way" aside)
// State gains `subagents`; subagent sessions carry `subagentKey`.

export interface SubagentWire {
  /** Unique across sessions: `${sessionId}/${id}`. */
  key: string;
  id: string;
  sessionId: string;
  origin: "model" | "btw";
  backend: string;
  title: string;
  /** Bounded. */
  prompt: string;
  cwd: string;
  status: "running" | "done" | "error";
  createdAt: number;
  settledAt?: number;
  errorText?: string;
  modelLabel?: string;
  tokens?: number;
  contextWindow?: number;
  turns: number;
  queued: number;
  /** One line describing current activity while running. */
  activity?: string;
}

export type TranscriptPartWire =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string; redacted?: boolean }
  | { type: "toolCall"; toolId: string; name: string; argsPreview?: string };

export type TranscriptItemWire =
  | { kind: "user"; text: string }
  | { kind: "assistant"; parts: TranscriptPartWire[] }
  | {
      kind: "toolResult";
      toolId: string;
      name: string;
      isError: boolean;
      outputPreview?: string;
    };

export interface TranscriptLiveWire {
  status: SubagentWire["status"];
  errorText?: string;
  liveAssistant?: { text: string; thinking: string };
  liveTools: Array<{
    toolId: string;
    name: string;
    argsPreview?: string;
    outputPreview?: string;
    done?: boolean;
    isError?: boolean;
  }>;
  queued: Array<{ text: string; kind: "steer" | "follow-up" }>;
}

/** reset: replace all items; otherwise append. */
export interface TranscriptEvent {
  reset: boolean;
  /** Items dropped before the first sent item (head-trimmed history). */
  omitted: boolean;
  items: TranscriptItemWire[];
  live: TranscriptLiveWire;
}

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

export const PROTOCOL = 1;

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
  /** "main" = the session Paseo drives; "subagent" = in-process child. */
  kind: "main" | "subagent";
  label: string;
  cwd: string;
}

export interface State {
  sessions: SessionWire[];
  terminals: TerminalWire[];
}

/** Byte range [startByte, endByte) of one stream, decoded as UTF-8. */
export interface Chunk {
  startByte: number;
  endByte: number;
  text: string;
  /** Bytes before startByte exist but are no longer readable. */
  lostBefore: boolean;
}

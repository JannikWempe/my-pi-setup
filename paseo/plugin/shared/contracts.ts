/**
 * Plugin contracts. The terminal/session shapes mirror the pi-side wire
 * protocol in paseo/pi-extension/src/protocol.ts (PROTOCOL = 1).
 */
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PROTOCOL = 1;

export const streamSchema = z.enum(["stdout", "stderr"]);
export type Stream = z.output<typeof streamSchema>;

const streamInfo = z.object({
  totalBytes: z.number(),
  truncatedBytes: z.number(),
  spillPath: z.string().optional(),
});

export const terminalSchema = z.object({
  key: z.string(),
  id: z.string(),
  sessionId: z.string(),
  title: z.string(),
  command: z.string(),
  cwd: z.string(),
  pid: z.number().optional(),
  status: z.enum(["running", "done", "failed", "killed"]),
  createdAt: z.number(),
  settledAt: z.number().optional(),
  exitCode: z.number().optional(),
  signal: z.string().optional(),
  errorText: z.string().optional(),
  stdout: streamInfo,
  stderr: streamInfo,
});
export type Terminal = z.output<typeof terminalSchema>;

export const sessionSchema = z.object({
  sessionId: z.string(),
  kind: z.enum(["main", "subagent"]),
  label: z.string(),
  cwd: z.string(),
});
export type Session = z.output<typeof sessionSchema>;

export const chunkSchema = z.object({
  startByte: z.number(),
  endByte: z.number(),
  text: z.string(),
  lostBefore: z.boolean(),
});
export type Chunk = z.output<typeof chunkSchema>;

const agentId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** Counts for every agent with a live pi bridge (drives composer pills). */
export const agentsWatch = defineSubscription({
  name: "agents.watch",
  input: z.object({}),
  event: z.object({
    agents: z.array(
      z.object({
        agentId: z.string(),
        workspaceId: z.string().optional(),
        running: z.number(),
        total: z.number(),
      }),
    ),
  }),
});

/** One agent's sessions and terminals; `connected: false` while no pi bridge answers. */
export const terminalsWatch = defineSubscription({
  name: "terminals.watch",
  input: z.object({ agentId }),
  event: z.discriminatedUnion("connected", [
    z.object({ connected: z.literal(false) }),
    z.object({
      connected: z.literal(true),
      sessions: z.array(sessionSchema),
      terminals: z.array(terminalSchema),
    }),
  ]),
});

/** Tail of one stream, then appended chunks. A chunk whose startByte is not
 * the previous endByte means output was skipped; the client starts over. */
export const terminalOutput = defineSubscription({
  name: "terminals.output",
  input: z.object({
    agentId,
    key: z.string(),
    stream: streamSchema,
    tailBytes: z.number().int().positive().max(1024 * 1024),
  }),
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("chunk"), chunk: chunkSchema }),
    z.object({ type: z.literal("gone") }),
  ]),
});

export const readOutput = defineRpc({
  name: "terminals.read",
  input: z.object({
    agentId,
    key: z.string(),
    stream: streamSchema,
    endByte: z.number(),
    maxBytes: z.number().int().positive().max(1024 * 1024),
  }),
  output: chunkSchema,
});

export const killTerminal = defineRpc({
  name: "terminals.kill",
  input: z.object({ agentId, key: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

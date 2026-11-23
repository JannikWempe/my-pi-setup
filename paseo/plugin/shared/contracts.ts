/**
 * Plugin contracts. The terminal/session shapes mirror the pi-side wire
 * protocol in paseo/pi-extension/src/protocol.ts (PROTOCOL = 2).
 */
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const PROTOCOL = 2;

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
  subagentKey: z.string().optional(),
  kind: z.enum(["main", "subagent"]),
  label: z.string(),
  cwd: z.string(),
});
export type Session = z.output<typeof sessionSchema>;

export const subagentSchema = z.object({
  key: z.string(),
  id: z.string(),
  sessionId: z.string(),
  origin: z.enum(["model", "btw"]),
  backend: z.string(),
  title: z.string(),
  prompt: z.string(),
  cwd: z.string(),
  status: z.enum(["running", "done", "error"]),
  createdAt: z.number(),
  settledAt: z.number().optional(),
  errorText: z.string().optional(),
  modelLabel: z.string().optional(),
  tokens: z.number().optional(),
  contextWindow: z.number().optional(),
  turns: z.number(),
  queued: z.number(),
  activity: z.string().optional(),
});
export type Subagent = z.output<typeof subagentSchema>;

const transcriptPart = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("thinking"), text: z.string(), redacted: z.boolean().optional() }),
  z.object({
    type: z.literal("toolCall"),
    toolId: z.string(),
    name: z.string(),
    argsPreview: z.string().optional(),
  }),
]);
export const transcriptItemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), text: z.string() }),
  z.object({ kind: z.literal("assistant"), parts: z.array(transcriptPart) }),
  z.object({
    kind: z.literal("toolResult"),
    toolId: z.string(),
    name: z.string(),
    isError: z.boolean(),
    outputPreview: z.string().optional(),
  }),
]);
export type TranscriptItem = z.output<typeof transcriptItemSchema>;

export const transcriptLiveSchema = z.object({
  status: z.enum(["running", "done", "error"]),
  errorText: z.string().optional(),
  liveAssistant: z.object({ text: z.string(), thinking: z.string() }).optional(),
  liveTools: z.array(
    z.object({
      toolId: z.string(),
      name: z.string(),
      argsPreview: z.string().optional(),
      outputPreview: z.string().optional(),
      done: z.boolean().optional(),
      isError: z.boolean().optional(),
    }),
  ),
  queued: z.array(z.object({ text: z.string(), kind: z.enum(["steer", "follow-up"]) })),
});
export type TranscriptLive = z.output<typeof transcriptLiveSchema>;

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
        subagentsRunning: z.number(),
        subagentsTotal: z.number(),
      }),
    ),
  }),
});

/** One agent's sessions, terminals and subagents; `connected: false` while no pi bridge answers. */
export const agentWatch = defineSubscription({
  name: "agent.watch",
  input: z.object({ agentId }),
  event: z.discriminatedUnion("connected", [
    z.object({ connected: z.literal(false) }),
    z.object({
      connected: z.literal(true),
      sessions: z.array(sessionSchema),
      terminals: z.array(terminalSchema),
      subagents: z.array(subagentSchema),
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

/** Transcript of one subagent: a reset (initial or after head trimming), then appends. */
export const subagentTranscript = defineSubscription({
  name: "subagents.transcript",
  input: z.object({ agentId, key: z.string() }),
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("transcript"),
      reset: z.boolean(),
      omitted: z.boolean(),
      items: z.array(transcriptItemSchema),
      live: transcriptLiveSchema,
    }),
    z.object({ type: z.literal("gone") }),
  ]),
});

export const subagentSend = defineRpc({
  name: "subagents.send",
  input: z.object({ agentId, key: z.string(), text: z.string().min(1).max(100_000) }),
  output: z.object({ ok: z.boolean() }),
});

export const subagentAbort = defineRpc({
  name: "subagents.abort",
  input: z.object({ agentId, key: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

export const subagentByTheWay = defineRpc({
  name: "subagents.btw",
  input: z.object({ agentId, prompt: z.string().min(1).max(100_000) }),
  output: z.object({ key: z.string() }),
});

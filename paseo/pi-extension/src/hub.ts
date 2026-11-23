/**
 * Socket hub: serves the background terminals of every pi session in this
 * process (main + in-process subagents) to the Paseo plugin server.
 *
 * Sources come from the generic in-process live registry that the
 * background-terminals extension publishes to; this module only reads them.
 */

import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import {
  listLiveSources,
  observeLiveSources,
  type LiveSource,
} from "../../../extensions/shared/live-registry.ts";
import {
  resolveSubagent,
  subagentSources,
  subagentsBySessionFile,
  subagentToWire,
  TranscriptCursor,
} from "./subagents.ts";
import {
  PROTOCOL,
  type Chunk,
  type SessionWire,
  type State,
  type Stream,
  type SubagentWire,
  type TerminalWire,
} from "./protocol.ts";

// --- Structural view of background-terminals' read model ------------------------

interface OutputLike {
  readonly text: string;
  readonly totalBytes: number;
  readonly truncatedBytes: number;
  readonly spillPath?: string;
}

interface SnapshotLike {
  readonly id: string;
  readonly command: string;
  readonly title: string;
  readonly cwd: string;
  readonly pid?: number;
  readonly status: TerminalWire["status"];
  readonly createdAt: number;
  readonly settledAt?: number;
  readonly exitCode?: number;
  readonly signal?: string;
  readonly errorText?: string;
  readonly stdout: OutputLike;
  readonly stderr: OutputLike;
}

export interface TerminalViewLike {
  list(): ReadonlyArray<SnapshotLike>;
  get(id: string): SnapshotLike | undefined;
  subscribe(listener: () => void): () => void;
  requestKill(id: string): void;
}

export const SOURCE_KIND = "background-terminals";

/** Cap per pushed follow chunk; a bigger burst skips ahead (client sees a gap). */
const FOLLOW_MAX_BYTES = 256 * 1024;
/** Cap per read request. */
const READ_MAX_BYTES = 1024 * 1024;

// --- Byte-range reads ----------------------------------------------------------

function skipContinuationBytes(buf: Buffer) {
  let skip = 0;
  while (skip < buf.length && (buf[skip]! & 0xc0) === 0x80) skip++;
  return skip;
}

function readFileRange(file: string, start: number, end: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(Math.max(0, end - start));
    const read = fs.readSync(fd, buf, 0, buf.length, start);
    return buf.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

/** Bytes [start, end) of the retained in-memory text (start ≥ truncatedBytes). */
function readMemoryRange(out: OutputLike, start: number, end: number): Buffer {
  const n = end - start;
  if (n <= 0) return Buffer.alloc(0);
  if (end === out.totalBytes && n <= FOLLOW_MAX_BYTES) {
    // Cheap tail: the last n+1 UTF-16 units encode ≥ n bytes of the stream
    // (the +1 absorbs a split surrogate pair at the slice start).
    const buf = Buffer.from(out.text.slice(-(n + 1)), "utf8");
    return buf.subarray(Math.max(0, buf.length - n));
  }
  const all = Buffer.from(out.text, "utf8");
  return all.subarray(start - out.truncatedBytes, end - out.truncatedBytes);
}

export function readRange(
  out: OutputLike,
  requestedStart: number,
  requestedEnd: number,
  maxBytes: number,
): Chunk {
  const end = Math.min(Math.max(0, requestedEnd), out.totalBytes);
  let start = Math.max(0, Math.min(requestedStart, end), end - maxBytes);
  let lostBefore = false;
  const parts: Buffer[] = [];
  if (start < out.truncatedBytes) {
    let fromFile: Buffer | undefined;
    if (out.spillPath) {
      try {
        fromFile = readFileRange(out.spillPath, start, out.truncatedBytes);
      } catch {
        fromFile = undefined;
      }
    }
    if (fromFile && fromFile.length === out.truncatedBytes - start) {
      parts.push(fromFile);
    } else {
      start = out.truncatedBytes;
      lostBefore = true;
    }
  }
  parts.push(readMemoryRange(out, Math.max(start, out.truncatedBytes), end));
  let buf = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  const skip = skipContinuationBytes(buf);
  if (skip > 0) {
    buf = buf.subarray(skip);
    start += skip;
  }
  return {
    startByte: start,
    endByte: start + buf.length,
    text: buf.toString("utf8"),
    lostBefore,
  };
}

// --- State ---------------------------------------------------------------------

function toWire(sessionId: string, snap: SnapshotLike): TerminalWire {
  const info = (out: OutputLike) => ({
    totalBytes: out.totalBytes,
    truncatedBytes: out.truncatedBytes,
    ...(out.spillPath ? { spillPath: out.spillPath } : {}),
  });
  return {
    key: `${sessionId}/${snap.id}`,
    id: snap.id,
    sessionId,
    title: snap.title,
    command: snap.command,
    cwd: snap.cwd,
    pid: snap.pid,
    status: snap.status,
    createdAt: snap.createdAt,
    settledAt: snap.settledAt,
    exitCode: snap.exitCode,
    signal: snap.signal,
    errorText: snap.errorText,
    stdout: info(snap.stdout),
    stderr: info(snap.stderr),
  };
}


type Source = LiveSource<TerminalViewLike>;

function sources(): Source[] {
  return listLiveSources<TerminalViewLike>(SOURCE_KIND);
}

export function buildState(): State {
  const sessions: SessionWire[] = [];
  const terminals: TerminalWire[] = [];
  const subagents: SubagentWire[] = [];
  const owners = subagentsBySessionFile();
  const ordered = sources().sort(
    (a, b) => Number(a.mode === "print") - Number(b.mode === "print"),
  );
  for (const source of ordered) {
    const list = source.value.list();
    if (list.length === 0) continue;
    const isChild = source.mode === "print";
    const owner = source.sessionFile ? owners.get(source.sessionFile) : undefined;
    sessions.push({
      sessionId: source.sessionId,
      kind: isChild ? "subagent" : "main",
      label: !isChild
        ? "Main session"
        : owner
          ? owner.title
          : `Subagent ${source.sessionId.slice(0, 8)}`,
      ...(owner ? { subagentKey: owner.key } : {}),
      cwd: source.cwd,
    });
    for (const snap of list) terminals.push(toWire(source.sessionId, snap));
  }
  for (const source of subagentSources()) {
    for (const snap of source.value.list())
      subagents.push(subagentToWire(source.sessionId, snap));
  }
  subagents.sort((a, b) => b.createdAt - a.createdAt);
  return { sessions, terminals, subagents };
}

function resolve(key: string) {
  const slash = key.lastIndexOf("/");
  if (slash <= 0) return undefined;
  const sessionId = key.slice(0, slash);
  const id = key.slice(slash + 1);
  const source = sources().find((s) => s.sessionId === sessionId);
  const snap = source?.value.get(id);
  return source && snap ? { source, snap, id } : undefined;
}

// --- Hub -----------------------------------------------------------------------

type Follow =
  | { type: "output"; key: string; stream: Stream; offset: number }
  | { type: "transcript"; key: string; cursor: TranscriptCursor };

interface Conn {
  socket: net.Socket;
  watching: boolean;
  lastState?: string;
  follows: Map<string, Follow>;
}

export interface HubOptions {
  socketPath: string;
  agentId: string;
  workspaceId?: string;
  throttleMs?: number;
}

export interface Hub {
  readonly socketPath: string;
  close(): Promise<void>;
}

function isStream(value: unknown): value is Stream {
  return value === "stdout" || value === "stderr";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

/** Resolves true when something is already serving `socketPath`. */
function probe(socketPath: string): Promise<boolean> {
  return new Promise((resolveProbe) => {
    const socket = net.connect(socketPath);
    const done = (live: boolean) => {
      socket.destroy();
      resolveProbe(live);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    setTimeout(() => done(false), 1000).unref();
  });
}

export async function startHub(options: HubOptions): Promise<Hub | undefined> {
  const { socketPath } = options;
  const throttleMs = options.throttleMs ?? 100;
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  // Another pi process for the same agent (e.g. one the agent started from
  // bash, inheriting PASEO_AGENT_ID) must not steal a live socket.
  if (await probe(socketPath)) return undefined;
  fs.rmSync(socketPath, { force: true });

  const conns = new Set<Conn>();
  type Subscribable = { value: { subscribe(l: () => void): () => void } };
  const viewSubs = new Map<Subscribable, () => void>();
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  const send = (conn: Conn, message: unknown) => {
    if (!conn.socket.destroyed) conn.socket.write(`${JSON.stringify(message)}\n`);
  };

  const flush = () => {
    timer = undefined;
    if (closed) return;
    let stateJson: string | undefined;
    let state: State | undefined;
    for (const conn of conns) {
      if (conn.watching) {
        state ??= buildState();
        stateJson ??= JSON.stringify(state);
        if (conn.lastState !== stateJson) {
          conn.lastState = stateJson;
          send(conn, { type: "event", event: "state", state });
        }
      }
      for (const [followId, follow] of conn.follows) {
        if (follow.type === "transcript") {
          const found = resolveSubagent(follow.key);
          if (!found) continue;
          const event = follow.cursor.next(found.snap);
          if (event)
            send(conn, { type: "event", event: "transcript", followId, transcript: event });
          continue;
        }
        const found = resolve(follow.key);
        if (!found) continue;
        const out = found.snap[follow.stream];
        if (out.totalBytes <= follow.offset) continue;
        const chunk = readRange(
          out,
          follow.offset,
          out.totalBytes,
          FOLLOW_MAX_BYTES,
        );
        follow.offset = chunk.endByte;
        send(conn, { type: "event", event: "output", followId, chunk });
      }
    }
  };

  const schedule = () => {
    if (timer || closed) return;
    timer = setTimeout(flush, throttleMs);
  };

  const resync = () => {
    const current = new Set<Subscribable>([
      ...sources(),
      ...subagentSources(),
    ]);
    for (const [source, unsub] of viewSubs) {
      if (current.has(source)) continue;
      unsub();
      viewSubs.delete(source);
    }
    for (const source of current) {
      if (!viewSubs.has(source))
        viewSubs.set(source, source.value.subscribe(schedule));
    }
    schedule();
  };
  const unobserve = observeLiveSources(resync);
  resync();

  const handle = (conn: Conn, method: string, params: Record<string, unknown>) => {
    switch (method) {
      case "state":
        return buildState();
      case "watch": {
        conn.watching = true;
        const state = buildState();
        conn.lastState = JSON.stringify(state);
        return state;
      }
      case "read": {
        const key = String(params.key ?? "");
        if (!isStream(params.stream)) throw new Error("invalid stream");
        const found = resolve(key);
        if (!found) throw new Error(`unknown terminal: ${key}`);
        const out = found.snap[params.stream];
        const end =
          typeof params.endByte === "number" ? params.endByte : out.totalBytes;
        const max = Math.min(
          typeof params.maxBytes === "number" ? params.maxBytes : 64 * 1024,
          READ_MAX_BYTES,
        );
        return readRange(out, end - max, end, max);
      }
      case "follow": {
        const followId = String(params.followId ?? "");
        const key = String(params.key ?? "");
        if (!followId) throw new Error("followId required");
        if (!isStream(params.stream)) throw new Error("invalid stream");
        if (!resolve(key)) throw new Error(`unknown terminal: ${key}`);
        const fromByte =
          typeof params.fromByte === "number" ? params.fromByte : 0;
        conn.follows.set(followId, {
          type: "output",
          key,
          stream: params.stream,
          offset: fromByte,
        });
        schedule();
        return { ok: true };
      }
      case "unfollow":
        conn.follows.delete(String(params.followId ?? ""));
        return { ok: true };
      case "kill": {
        const key = String(params.key ?? "");
        const found = resolve(key);
        if (!found) throw new Error(`unknown terminal: ${key}`);
        // Same path as `x` in /ps: the settle still reaches the model.
        found.source.value.requestKill(found.id);
        return { ok: true };
      }
      case "subagents.follow": {
        const followId = String(params.followId ?? "");
        const key = String(params.key ?? "");
        if (!followId) throw new Error("followId required");
        if (!resolveSubagent(key)) throw new Error(`unknown subagent: ${key}`);
        conn.follows.set(followId, { type: "transcript", key, cursor: new TranscriptCursor() });
        schedule();
        return { ok: true };
      }
      case "subagents.send": {
        const found = resolveSubagent(String(params.key ?? ""));
        const text = typeof params.text === "string" ? params.text.trim() : "";
        if (!found) throw new Error("unknown subagent");
        if (!text) throw new Error("text required");
        found.source.value.requestSend(found.id, text);
        return { ok: true };
      }
      case "subagents.abort": {
        const found = resolveSubagent(String(params.key ?? ""));
        if (!found) throw new Error("unknown subagent");
        // Same path as the TUI dashboard: the result still reaches the model.
        found.source.value.requestAbort(found.id);
        return { ok: true };
      }
      case "subagents.btw": {
        const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
        if (!prompt) throw new Error("prompt required");
        const main = subagentSources().find((s) => s.mode !== "print");
        if (!main) throw new Error("no main pi session");
        return main.value
          .startByTheWay(prompt)
          .then((id) => ({ key: `${main.sessionId}/${id}` }));
      }
      default:
        throw new Error(`unknown method: ${method}`);
    }
  };

  const server = net.createServer((socket) => {
    const conn: Conn = { socket, watching: false, follows: new Map() };
    conns.add(conn);
    socket.setEncoding("utf8");
    let buffered = "";
    socket.on("data", (data: string) => {
      buffered += data;
      let newline: number;
      while ((newline = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        let message: Record<string, unknown>;
        try {
          message = asRecord(JSON.parse(line));
        } catch {
          continue;
        }
        if (message.type !== "request") continue;
        const id = message.id;
        const fail = (error: unknown) =>
          send(conn, {
            type: "response",
            id,
            error: error instanceof Error ? error.message : String(error),
          });
        try {
          void Promise.resolve(
            handle(conn, String(message.method ?? ""), asRecord(message.params)),
          ).then((result) => send(conn, { type: "response", id, result }), fail);
        } catch (error) {
          fail(error);
        }
      }
      if (buffered.length > 1024 * 1024) socket.destroy();
    });
    socket.on("error", () => {});
    socket.on("close", () => conns.delete(conn));
    send(conn, {
      type: "hello",
      protocol: PROTOCOL,
      agentId: options.agentId,
      workspaceId: options.workspaceId,
      pid: process.pid,
      cwd: process.cwd(),
    });
  });
  server.unref();

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolveListen();
    });
  });
  fs.chmodSync(socketPath, 0o600);
  const inode = fs.statSync(socketPath).ino;

  /** Only remove the socket file if it is still ours. */
  const unlinkOwn = () => {
    try {
      if (fs.statSync(socketPath).ino === inode) fs.rmSync(socketPath);
    } catch {
      // Already gone.
    }
  };
  process.once("exit", unlinkOwn);

  return {
    socketPath,
    close: async () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      unobserve();
      for (const unsub of viewSubs.values()) unsub();
      viewSubs.clear();
      for (const conn of conns) conn.socket.destroy();
      conns.clear();
      process.off("exit", unlinkOwn);
      await new Promise<void>((done) => server.close(() => done()));
      unlinkOwn();
    },
  };
}

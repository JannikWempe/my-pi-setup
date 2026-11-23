import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { publishLiveSource } from "../../extensions/shared/live-registry.ts";
import { readRange, startHub, type Hub, type TerminalViewLike } from "./src/hub.ts";
import type { SubagentLike, SubagentsLiveLike } from "./src/subagents.ts";

// --- Fakes ----------------------------------------------------------------------

function fakeTerminal(id: string) {
  const out = { text: "", totalBytes: 0, truncatedBytes: 0 } as {
    text: string;
    totalBytes: number;
    truncatedBytes: number;
    spillPath?: string;
  };
  return {
    id,
    command: `cmd ${id}`,
    title: `title ${id}`,
    cwd: "/tmp",
    pid: 123,
    status: "running" as "running" | "killed",
    createdAt: 1,
    stdout: out,
    stderr: { text: "", totalBytes: 0, truncatedBytes: 0 },
  };
}

function fakeView() {
  const terminals = new Map<string, ReturnType<typeof fakeTerminal>>();
  const listeners = new Set<() => void>();
  const killed: string[] = [];
  const notify = () => listeners.forEach((l) => l());
  const view: TerminalViewLike = {
    list: () => [...terminals.values()],
    get: (id) => terminals.get(id),
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    requestKill: (id) => {
      killed.push(id);
      const t = terminals.get(id);
      if (t) t.status = "killed";
      notify();
    },
  };
  return {
    view,
    killed,
    add(id: string) {
      terminals.set(id, fakeTerminal(id));
      notify();
      return terminals.get(id)!;
    },
    write(id: string, text: string) {
      const out = terminals.get(id)!.stdout;
      out.text += text;
      out.totalBytes += Buffer.byteLength(text);
      notify();
    },
  };
}

function fakeSubagents() {
  const subs = new Map<string, SubagentLike & { transcript: any[]; status: any; liveAssistant?: any }>();
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const notify = () => listeners.forEach((l) => l());
  const value: SubagentsLiveLike = {
    list: () => [...subs.values()],
    get: (id) => subs.get(id),
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    requestSend: (id, text) => calls.push(`send ${id} ${text}`),
    requestAbort: (id) => calls.push(`abort ${id}`),
    startByTheWay: async (prompt) => {
      calls.push(`btw ${prompt}`);
      return "btw-1";
    },
  };
  return {
    value,
    calls,
    notify,
    add(id: string, sessionFilePath?: string) {
      const sub = {
        id,
        origin: "model" as const,
        backend: "pi",
        title: `sub ${id}`,
        prompt: "do it",
        cwd: "/repo",
        status: "running" as const,
        createdAt: 5,
        meta: { sessionFilePath },
        usage: {},
        transcript: [] as any[],
        liveAssistant: undefined as { text: string; thinking: string } | undefined,
        liveTools: [],
        queued: [],
        turns: 0,
      };
      subs.set(id, sub);
      notify();
      return sub;
    },
  };
}

// --- Client ---------------------------------------------------------------------

function connect(socketPath: string) {
  const socket = net.connect(socketPath);
  socket.setEncoding("utf8");
  const messages: any[] = [];
  const waiters: Array<{ match: (m: any) => boolean; resolve: (m: any) => void }> = [];
  let buffered = "";
  socket.on("data", (data: string) => {
    buffered += data;
    let nl: number;
    while ((nl = buffered.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffered.slice(0, nl));
      buffered = buffered.slice(nl + 1);
      const waiter = waiters.findIndex((w) => w.match(message));
      if (waiter >= 0) waiters.splice(waiter, 1)[0]!.resolve(message);
      else messages.push(message);
    }
  });
  let nextId = 0;
  const next = (match: (m: any) => boolean) =>
    new Promise<any>((resolve) => {
      const queued = messages.findIndex(match);
      if (queued >= 0) return resolve(messages.splice(queued, 1)[0]);
      waiters.push({ match, resolve });
    });
  return {
    socket,
    next,
    async request(method: string, params: object = {}) {
      const id = ++nextId;
      socket.write(`${JSON.stringify({ type: "request", id, method, params })}\n`);
      const response = await next((m) => m.type === "response" && m.id === id);
      if (response.error) throw new Error(response.error);
      return response.result;
    },
  };
}

// --- Tests ----------------------------------------------------------------------

let dir: string;
let hub: Hub;
const main = fakeView();
const child = fakeView();
const subs = fakeSubagents();
const unpublish: Array<() => void> = [];

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-bridge-"));
  unpublish.push(
    publishLiveSource({
      kind: "background-terminals",
      sessionId: "main-session",
      mode: "rpc",
      cwd: "/repo",
      value: main.view,
    }),
    publishLiveSource({
      kind: "background-terminals",
      sessionId: "child-session-123",
      sessionFile: "/sessions/child.jsonl",
      mode: "print",
      cwd: "/repo",
      value: child.view,
    }),
    publishLiveSource({
      kind: "subagents",
      sessionId: "main-session",
      mode: "rpc",
      cwd: "/repo",
      value: subs.value,
    }),
  );
  const started = await startHub({
    socketPath: path.join(dir, "agent.sock"),
    agentId: "agent-1",
    workspaceId: "ws-1",
    throttleMs: 10,
  });
  assert.ok(started);
  hub = started;
});

after(async () => {
  await hub.close();
  unpublish.forEach((u) => u());
  fs.rmSync(dir, { recursive: true, force: true });
});

test("hello, then state grouped by session", async () => {
  main.add("bt-1");
  child.add("bt-1");
  const client = connect(hub.socketPath);
  const hello = await client.next((m) => m.type === "hello");
  assert.equal(hello.agentId, "agent-1");
  assert.equal(hello.workspaceId, "ws-1");
  assert.equal(hello.protocol, 2);
  const state = await client.request("state");
  assert.deepEqual(
    state.sessions.map((s: any) => [s.kind, s.sessionId]),
    [
      ["main", "main-session"],
      ["subagent", "child-session-123"],
    ],
  );
  assert.deepEqual(
    state.terminals.map((t: any) => t.key),
    ["main-session/bt-1", "child-session-123/bt-1"],
  );
  client.socket.destroy();
});

test("watch pushes state changes", async () => {
  const client = connect(hub.socketPath);
  await client.request("watch");
  main.add("bt-2");
  const event = await client.next(
    (m) => m.event === "state" && m.state.terminals.some((t: any) => t.id === "bt-2"),
  );
  assert.ok(event);
  client.socket.destroy();
});

test("read and follow stream output, kill routes to requestKill", async () => {
  const client = connect(hub.socketPath);
  main.write("bt-1", "héllo ");
  const chunk = await client.request("read", {
    key: "main-session/bt-1",
    stream: "stdout",
    maxBytes: 1024,
  });
  assert.equal(chunk.text, "héllo ");
  assert.equal(chunk.endByte, 7);
  await client.request("follow", {
    followId: "f1",
    key: "main-session/bt-1",
    stream: "stdout",
    fromByte: chunk.endByte,
  });
  main.write("bt-1", "wörld");
  const out = await client.next((m) => m.event === "output" && m.followId === "f1");
  assert.equal(out.chunk.text, "wörld");
  assert.equal(out.chunk.startByte, 7);

  await client.request("kill", { key: "main-session/bt-1" });
  assert.deepEqual(main.killed, ["bt-1"]);
  await assert.rejects(client.request("kill", { key: "nope/bt-1" }));
  client.socket.destroy();
});

test("a second hub does not steal a live socket", async () => {
  const second = await startHub({
    socketPath: hub.socketPath,
    agentId: "agent-1",
  });
  assert.equal(second, undefined);
});

test("readRange: truncated memory falls back to spill file, else lostBefore", () => {
  const file = path.join(dir, "spill.txt");
  const full = "0123456789abcdef";
  fs.writeFileSync(file, full);
  const out = { text: full.slice(10), totalBytes: 16, truncatedBytes: 10, spillPath: file };
  assert.deepEqual(readRange(out, 4, 16, 100), {
    startByte: 4,
    endByte: 16,
    text: full.slice(4),
    lostBefore: false,
  });
  const noSpill = { ...out, spillPath: undefined };
  assert.deepEqual(readRange(noSpill, 4, 16, 100), {
    startByte: 10,
    endByte: 16,
    text: "abcdef",
    lostBefore: true,
  });
  // A start inside a multi-byte char snaps forward to the next boundary.
  const utf = { text: "aé", totalBytes: 3, truncatedBytes: 0 };
  assert.equal(readRange(utf, 2, 3, 100).text, "");
  assert.equal(readRange(utf, 1, 3, 100).text, "é");
});

test("subagents: state, child labels, transcript follow, send/abort/btw", async () => {
  const sub = subs.add("sa-1", "/sessions/child.jsonl");
  const client = connect(hub.socketPath);
  const state = await client.request("state");
  assert.deepEqual(
    state.subagents.map((s: any) => [s.key, s.title, s.status]),
    [["main-session/sa-1", "sub sa-1", "running"]],
  );
  const childSession = state.sessions.find((s: any) => s.sessionId === "child-session-123");
  assert.equal(childSession.label, "sub sa-1");
  assert.equal(childSession.subagentKey, "main-session/sa-1");

  sub.transcript.push({ kind: "user", text: "do it" });
  await client.request("subagents.follow", { followId: "t", key: "main-session/sa-1" });
  const first = await client.next((m) => m.event === "transcript");
  assert.equal(first.transcript.reset, true);
  assert.deepEqual(first.transcript.items, [{ kind: "user", text: "do it" }]);

  sub.liveAssistant = { text: "work", thinking: "" };
  sub.transcript.push({ kind: "assistant", parts: [{ type: "text", text: "done" }] });
  subs.notify();
  const second = await client.next((m) => m.event === "transcript");
  assert.equal(second.transcript.reset, false);
  assert.equal(second.transcript.items.length, 1);
  assert.equal(second.transcript.live.liveAssistant.text, "work");

  // Head trimming that drops the last sent item forces a reset.
  sub.transcript.splice(0, 2, { kind: "user", text: "again" });
  subs.notify();
  const third = await client.next((m) => m.event === "transcript");
  assert.equal(third.transcript.reset, true);

  await client.request("subagents.send", { key: "main-session/sa-1", text: " steer " });
  await client.request("subagents.abort", { key: "main-session/sa-1" });
  assert.deepEqual(await client.request("subagents.btw", { prompt: "why?" }), {
    key: "main-session/btw-1",
  });
  assert.deepEqual(subs.calls, ["send sa-1 steer", "abort sa-1", "btw why?"]);
  await assert.rejects(client.request("subagents.send", { key: "main-session/sa-1", text: " " }));
  client.socket.destroy();
});

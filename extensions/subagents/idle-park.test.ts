/**
 * Idle parking: settled subagents release their live session (for claude and
 * codex, a child process) after IdleParkMs, and come back through
 * `resume` on the next send. Uses a tracking wrapper around the scripted
 * stub backend to observe how many native sessions are open.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { BackendRegistry, type SubagentBackend } from "./src/backend.ts";
import { makeStubBackend } from "./src/backends/stub.ts";
import type {
  BackendName,
  ParentContext,
  SpawnTask,
  SubagentMeta,
} from "./src/domain.ts";
import {
  IdleParkMs,
  SubagentManager,
  SubagentManagerLive,
  type SubagentManagerShape,
} from "./src/manager.ts";
import { runTool } from "./src/runtime.ts";

const IDLE_MS = 60;

interface Tracker {
  open: number;
  spawns: number;
  resumes: number;
  resumable: boolean;
  /** End the event stream of every open session, as if the backend died. */
  killAll(): void;
}

function trackedBackend(tracker: Tracker): SubagentBackend {
  const stub = makeStubBackend({
    backend: "claude",
    defaultModelLabel: "claude/sonnet",
    contextWindow: 200_000,
    toolName: "Bash",
    cadenceMs: 5,
  });
  const kills = new Set<() => void>();
  tracker.killAll = () => {
    for (const kill of [...kills]) kill();
  };
  const track = (open: ReturnType<SubagentBackend["spawn"]>) =>
    Effect.gen(function* () {
      const session = yield* open;
      tracker.open++;
      let kill!: () => void;
      const killed = new Promise<void>((resolve) => {
        kill = resolve;
      });
      kills.add(kill);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          tracker.open--;
          kills.delete(kill);
        }),
      );
      return {
        ...session,
        events: session.events.pipe(
          Stream.interruptWhen(Effect.promise(() => killed)),
        ),
      };
    });
  return {
    ...stub,
    spawn: (task) => {
      tracker.spawns++;
      return track(stub.spawn(task));
    },
    resume: (task) => {
      tracker.resumes++;
      return track(stub.resume(task));
    },
    canResume: (meta: SubagentMeta) =>
      tracker.resumable && stub.canResume(meta),
  };
}

const parent: ParentContext = {
  parentCwd: process.cwd(),
  projectTrusted: false,
};

function task(prompt: string): SpawnTask {
  return { prompt, title: "test", cwd: process.cwd(), parent };
}

async function withManager(
  run: (
    manager: SubagentManagerShape,
    runtime: ManagedRuntime.ManagedRuntime<SubagentManager, never>,
    tracker: Tracker,
  ) => Promise<void>,
) {
  const tracker: Tracker = {
    open: 0,
    spawns: 0,
    resumes: 0,
    resumable: true,
    killAll: () => {},
  };
  const registry = Layer.sync(
    BackendRegistry,
    () =>
      new Map<BackendName, SubagentBackend>([
        ["claude", trackedBackend(tracker)],
      ]),
  );
  const runtime = ManagedRuntime.make(
    SubagentManagerLive.pipe(
      Layer.provide(registry),
      Layer.provide(Layer.succeed(IdleParkMs, IDLE_MS)),
    ),
  );
  try {
    const manager = await runtime.runPromise(SubagentManager);
    await run(manager, runtime, tracker);
  } finally {
    await runtime.dispose();
  }
  assert.equal(tracker.open, 0, "every native session is closed on dispose");
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(condition: () => boolean, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await delay(5);
  }
}

test("an idle subagent is parked and resumes on the next send", async () => {
  await withManager(async (manager, runtime, tracker) => {
    const snap = await runTool(runtime, manager.spawn("claude", task("One")));
    await runTool(runtime, manager.waitFor([snap.id]));
    assert.equal(tracker.open, 1, "the session stays live right after settle");

    await until(() => tracker.open === 0);
    const parked = manager.view.get(snap.id);
    assert.equal(parked?.status, "done");
    assert.match(parked?.finalText ?? "", /completed: One/);
    const transcriptLength = parked?.transcript.length ?? 0;

    await runTool(runtime, manager.send(snap.id, "Two"));
    await runTool(runtime, manager.waitFor([snap.id]));
    const resumed = manager.view.get(snap.id);
    assert.equal(tracker.resumes, 1);
    assert.equal(resumed?.status, "done");
    assert.match(resumed?.finalText ?? "", /completed: Two/);
    // The in-memory transcript survives parking.
    assert.ok((resumed?.transcript.length ?? 0) > transcriptLength);
    assert.equal(resumed?.meta.nativeSessionId, snap.meta.nativeSessionId);
  });
});

test("a follow-up within the idle window reuses the live session", async () => {
  await withManager(async (manager, runtime, tracker) => {
    const snap = await runTool(runtime, manager.spawn("claude", task("One")));
    await runTool(runtime, manager.waitFor([snap.id]));
    await runTool(runtime, manager.send(snap.id, "Two"));
    await runTool(runtime, manager.waitFor([snap.id]));
    assert.equal(tracker.resumes, 0);
    assert.equal(tracker.spawns, 1);
  });
});

test("an open takeover view keeps the session live", async () => {
  await withManager(async (manager, runtime, tracker) => {
    const snap = await runTool(runtime, manager.spawn("claude", task("One")));
    const unsubscribe = manager.view.subscribeTo(snap.id, () => {});
    await runTool(runtime, manager.waitFor([snap.id]));
    await delay(IDLE_MS * 3);
    assert.equal(tracker.open, 1);
    unsubscribe();
    await until(() => tracker.open === 0);
  });
});

test("sessions that cannot be resumed are never parked", async () => {
  await withManager(async (manager, runtime, tracker) => {
    tracker.resumable = false;
    const snap = await runTool(runtime, manager.spawn("claude", task("One")));
    await runTool(runtime, manager.waitFor([snap.id]));
    await delay(IDLE_MS * 3);
    assert.equal(tracker.open, 1);
  });
});

test("a session that dies on its own is resumed by the next send", async () => {
  await withManager(async (manager, runtime, tracker) => {
    // Rule out idle parking: only the dead-stream path may close it.
    tracker.resumable = false;
    const snap = await runTool(runtime, manager.spawn("claude", task("One")));
    await runTool(runtime, manager.waitFor([snap.id]));
    tracker.killAll();
    await until(() => tracker.open === 0);

    await runTool(runtime, manager.send(snap.id, "Two"));
    await runTool(runtime, manager.waitFor([snap.id]));
    assert.equal(tracker.resumes, 1);
    assert.match(manager.view.get(snap.id)?.finalText ?? "", /completed: Two/);
  });
});

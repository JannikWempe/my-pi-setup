/**
 * Process-wide registry of live extension state, for in-process observers
 * (e.g. an optional bridge that mirrors state into another UI).
 *
 * Each pi session (the main one and every in-process subagent session) loads
 * its own extension instances, and jiti may load this module more than once,
 * so the registry lives on globalThis under a well-known symbol instead of in
 * module state. Publishing is free when nobody observes.
 */

const REGISTRY_KEY = Symbol.for("pi-agent.live-registry.v1");

export interface LiveSource<T = unknown> {
  /** What is published, e.g. "background-terminals". */
  readonly kind: string;
  readonly sessionId: string;
  readonly sessionFile?: string;
  /** ctx.mode of the publishing session: "tui" | "rpc" | "json" | "print". */
  readonly mode: string;
  readonly cwd: string;
  readonly value: T;
}

interface Registry {
  readonly sources: Set<LiveSource>;
  readonly listeners: Set<() => void>;
}

function registry(): Registry {
  const g = globalThis as { [REGISTRY_KEY]?: Registry };
  return (g[REGISTRY_KEY] ??= { sources: new Set(), listeners: new Set() });
}

function notify() {
  for (const listener of [...registry().listeners]) {
    try {
      listener();
    } catch {
      // An observer must not break publishers.
    }
  }
}

/** Publish a source; returns an idempotent unpublish. */
export function publishLiveSource<T>(source: LiveSource<T>): () => void {
  registry().sources.add(source);
  notify();
  return () => {
    if (registry().sources.delete(source)) notify();
  };
}

export function listLiveSources<T>(kind: string): LiveSource<T>[] {
  return [...registry().sources].filter(
    (source): source is LiveSource<T> => source.kind === kind,
  );
}

/** Called after every publish/unpublish. */
export function observeLiveSources(listener: () => void): () => void {
  registry().listeners.add(listener);
  return () => {
    registry().listeners.delete(listener);
  };
}

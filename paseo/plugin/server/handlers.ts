import type { PluginSubscriptionContext } from "@getpaseo/plugin/server";
import type { z } from "zod";
import type {
  agentsWatch,
  agentWatch,
  Chunk,
  Session,
  Stream,
  Subagent,
  subagentTranscript,
  Terminal,
  terminalOutput,
} from "../shared/contracts";
import { BridgeConnection, listSocketAgentIds, sleep } from "./bridge";

type EventOf<C extends { event: z.ZodType }> = z.input<C["event"]>;
type Push<C extends { event: z.ZodType }> = PluginSubscriptionContext<EventOf<C>>;

interface BridgeState {
  sessions: Session[];
  terminals: Terminal[];
  subagents: Subagent[];
}

const RETRY_MS = 2000;

/** Resolves when the connection closes or the signal aborts. */
function untilClosed(connection: BridgeConnection, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (connection.closed || signal.aborted) return resolve();
    connection.onClose(resolve);
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

// --- agent.watch -----------------------------------------------------------------

export function watchAgent(
  { agentId }: { agentId: string },
  { push, signal }: Push<typeof agentWatch>,
) {
  void (async () => {
    let announcedDisconnected = false;
    while (!signal.aborted) {
      let connection: BridgeConnection;
      try {
        connection = await BridgeConnection.connect(agentId, signal);
      } catch {
        if (!announcedDisconnected) {
          announcedDisconnected = true;
          await push({ connected: false });
        }
        await sleep(RETRY_MS, signal);
        continue;
      }
      announcedDisconnected = false;
      connection.onEvent((event) => {
        if (event.event !== "state") return;
        const state = event.state as BridgeState;
        void push({ connected: true, ...state });
      });
      try {
        const state = await connection.request<BridgeState>("watch");
        await push({ connected: true, ...state });
        await untilClosed(connection, signal);
      } catch {
        // Fall through: reconnect.
      } finally {
        connection.close();
      }
      if (!signal.aborted) {
        announcedDisconnected = true;
        await push({ connected: false });
        await sleep(RETRY_MS, signal);
      }
    }
  })();
}

// --- terminals.output ------------------------------------------------------------

export function followOutput(
  input: { agentId: string; key: string; stream: Stream; tailBytes: number },
  { push, signal }: Push<typeof terminalOutput>,
) {
  void (async () => {
    let connection: BridgeConnection | undefined;
    try {
      connection = await BridgeConnection.connect(input.agentId, signal);
      const live = connection;
      live.onEvent((event) => {
        if (event.event === "output" && event.followId === "output") {
          void push({ type: "chunk", chunk: event.chunk as Chunk });
        }
      });
      const tail = await live.request<Chunk>("read", {
        key: input.key,
        stream: input.stream,
        maxBytes: input.tailBytes,
      });
      await push({ type: "chunk", chunk: tail });
      await live.request("follow", {
        followId: "output",
        key: input.key,
        stream: input.stream,
        fromByte: tail.endByte,
      });
      await untilClosed(live, signal);
    } catch {
      // Unknown terminal or no bridge.
    } finally {
      connection?.close();
    }
    if (!signal.aborted) await push({ type: "gone" });
  })();
}

// --- subagents.transcript ----------------------------------------------------------

export function followTranscript(
  input: { agentId: string; key: string },
  { push, signal }: Push<typeof subagentTranscript>,
) {
  void (async () => {
    let connection: BridgeConnection | undefined;
    try {
      connection = await BridgeConnection.connect(input.agentId, signal);
      const live = connection;
      live.onEvent((event) => {
        if (event.event === "transcript" && event.followId === "transcript") {
          void push({ type: "transcript", ...(event.transcript as object) } as EventOf<typeof subagentTranscript>);
        }
      });
      await live.request("subagents.follow", { followId: "transcript", key: input.key });
      await untilClosed(live, signal);
    } catch {
      // Unknown subagent or no bridge.
    } finally {
      connection?.close();
    }
    if (!signal.aborted) await push({ type: "gone" });
  })();
}

// --- agents.watch (shared monitor) -----------------------------------------------

type AgentSummary = EventOf<typeof agentsWatch>["agents"][number];

class AgentsMonitor {
  private readonly listeners = new Set<(agents: AgentSummary[]) => void>();
  private readonly connections = new Map<string, BridgeConnection | "connecting">();
  private readonly summaries = new Map<string, AgentSummary>();
  private scanTimer: NodeJS.Timeout | undefined;
  private lastJson = "";

  subscribe(listener: (agents: AgentSummary[]) => void) {
    this.listeners.add(listener);
    listener(this.snapshot());
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  }

  private snapshot() {
    return [...this.summaries.values()].sort((a, b) => a.agentId.localeCompare(b.agentId));
  }

  private emit() {
    const agents = this.snapshot();
    const json = JSON.stringify(agents);
    if (json === this.lastJson) return;
    this.lastJson = json;
    for (const listener of this.listeners) listener(agents);
  }

  private start() {
    this.scan();
    this.scanTimer = setInterval(() => this.scan(), 3000);
  }

  stop() {
    if (this.scanTimer) clearInterval(this.scanTimer);
    this.scanTimer = undefined;
    for (const connection of this.connections.values()) {
      if (connection !== "connecting") connection.close();
    }
    this.connections.clear();
    this.summaries.clear();
    this.lastJson = "";
  }

  private scan() {
    for (const agentId of listSocketAgentIds()) {
      if (this.connections.has(agentId)) continue;
      this.connections.set(agentId, "connecting");
      void this.connect(agentId);
    }
  }

  private update(agentId: string, workspaceId: string | undefined, state: BridgeState) {
    this.summaries.set(agentId, {
      agentId,
      workspaceId,
      running: state.terminals.filter((t) => t.status === "running").length,
      total: state.terminals.length,
      subagentsRunning: state.subagents.filter((s) => s.status === "running").length,
      subagentsTotal: state.subagents.length,
    });
    this.emit();
  }

  private async connect(agentId: string) {
    let connection: BridgeConnection;
    try {
      connection = await BridgeConnection.connect(agentId);
    } catch {
      this.connections.delete(agentId);
      return;
    }
    if (!this.scanTimer) {
      connection.close();
      return;
    }
    this.connections.set(agentId, connection);
    const workspaceId = connection.hello.workspaceId;
    connection.onEvent((event) => {
      if (event.event === "state") this.update(agentId, workspaceId, event.state as BridgeState);
    });
    connection.onClose(() => {
      this.connections.delete(agentId);
      if (this.summaries.delete(agentId)) this.emit();
    });
    try {
      this.update(agentId, workspaceId, await connection.request<BridgeState>("watch"));
    } catch {
      connection.close();
    }
  }
}

export const agentsMonitor = new AgentsMonitor();

export function watchAgents(_input: object, { push, signal }: Push<typeof agentsWatch>) {
  const unsubscribe = agentsMonitor.subscribe((agents) => void push({ agents }));
  signal.addEventListener("abort", unsubscribe, { once: true });
}

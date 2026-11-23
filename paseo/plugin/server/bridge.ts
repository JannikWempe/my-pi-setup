/** Client for the pi-side bridge socket (paseo/pi-extension). */
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PROTOCOL } from "../shared/contracts";

export const SOCKET_DIR = path.join(os.homedir(), ".pi", "agent", "run", "paseo");

export function socketPathFor(agentId: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(agentId)) throw new Error("invalid agent id");
  return path.join(SOCKET_DIR, `${agentId}.sock`);
}

/** Agent ids with a socket file (not necessarily live). */
export function listSocketAgentIds(): string[] {
  try {
    return fs
      .readdirSync(SOCKET_DIR)
      .filter((name) => name.endsWith(".sock"))
      .map((name) => name.slice(0, -".sock".length));
  } catch {
    return [];
  }
}

export interface Hello {
  protocol: number;
  agentId: string;
  workspaceId?: string;
  pid: number;
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

export class BridgeConnection {
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly eventListeners = new Set<(event: Record<string, unknown>) => void>();
  private readonly closeListeners = new Set<() => void>();
  closed = false;
  private readonly socket: net.Socket;
  readonly hello: Hello;

  private constructor(socket: net.Socket, hello: Hello) {
    this.socket = socket;
    this.hello = hello;
  }

  /** Connects and waits for the hello line. Rejects when no bridge answers. */
  static connect(agentId: string, signal?: AbortSignal): Promise<BridgeConnection> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPathFor(agentId));
      socket.setEncoding("utf8");
      let connection: BridgeConnection | undefined;
      let buffered = "";
      const fail = (error: Error) => {
        socket.destroy();
        if (!connection) reject(error);
      };
      const timeout = setTimeout(() => fail(new Error("bridge hello timeout")), 3000);
      const onAbort = () => fail(new Error("aborted"));
      signal?.addEventListener("abort", onAbort, { once: true });
      socket.on("data", (data: string) => {
        buffered += data;
        let newline: number;
        while ((newline = buffered.indexOf("\n")) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          let message: Record<string, unknown>;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (!connection) {
            if (message.type !== "hello") continue;
            clearTimeout(timeout);
            if (message.protocol !== PROTOCOL) {
              fail(new Error(`pi bridge protocol ${String(message.protocol)}, expected ${PROTOCOL}`));
              return;
            }
            connection = new BridgeConnection(socket, message as unknown as Hello);
            resolve(connection);
            continue;
          }
          connection.dispatch(message);
        }
      });
      socket.on("error", (error) => {
        clearTimeout(timeout);
        fail(error);
      });
      socket.on("close", () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        if (!connection) reject(new Error("bridge closed"));
        connection?.handleClose();
      });
    });
  }

  private dispatch(message: Record<string, unknown>) {
    if (message.type === "response" && typeof message.id === "number") {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (typeof message.error === "string") pending.reject(new Error(message.error));
      else pending.resolve(message.result);
      return;
    }
    if (message.type === "event") for (const listener of this.eventListeners) listener(message);
  }

  private handleClose() {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) pending.reject(new Error("bridge closed"));
    this.pending.clear();
    for (const listener of this.closeListeners) listener();
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("bridge closed"));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.write(`${JSON.stringify({ type: "request", id, method, params })}\n`);
    });
  }

  onEvent(listener: (event: Record<string, unknown>) => void) {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onClose(listener: () => void) {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close() {
    this.socket.destroy();
  }
}

/** One-shot request on a fresh connection. */
export async function bridgeRequest<T>(agentId: string, method: string, params: Record<string, unknown>) {
  const connection = await BridgeConnection.connect(agentId);
  try {
    return await connection.request<T>(method, params);
  } finally {
    connection.close();
  }
}

export function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

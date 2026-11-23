/**
 * Paseo bridge — exposes this pi process's background terminals to the
 * pi-bridge Paseo plugin over a Unix socket. A no-op unless Paseo started pi
 * (PASEO_AGENT_ID is set), so it is safe to load everywhere.
 *
 * Loaded via the machine-local settings.json `extensions` entry; see
 * ../README.md.
 */

import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { startHub, type Hub } from "./src/hub.ts";

const HUB_KEY = Symbol.for("pi-agent.paseo-bridge.hub.v1");

export function socketPathFor(agentId: string) {
  return path.join(os.homedir(), ".pi", "agent", "run", "paseo", `${agentId}.sock`);
}

export default function (_pi: ExtensionAPI) {
  const agentId = process.env.PASEO_AGENT_ID;
  if (!agentId || !/^[A-Za-z0-9_-]{1,64}$/.test(agentId)) return;
  // Every session in the process (main + in-process subagents) loads this
  // extension; one hub per process serves them all.
  const g = globalThis as { [HUB_KEY]?: Promise<Hub | undefined> };
  g[HUB_KEY] ??= startHub({
    socketPath: socketPathFor(agentId),
    agentId,
    workspaceId: process.env.PASEO_WORKSPACE_ID,
  }).catch((error) => {
    console.error("paseo-bridge: failed to start", error);
    return undefined;
  });
}

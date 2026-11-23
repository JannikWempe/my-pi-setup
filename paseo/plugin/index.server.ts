import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  agentsWatch,
  type Chunk,
  killTerminal,
  readOutput,
  terminalOutput,
  terminalsWatch,
} from "./shared/contracts";
import { bridgeRequest } from "./server/bridge";
import { agentsMonitor, followOutput, watchAgents, watchTerminals } from "./server/handlers";

export default function contribute(server: PluginServerContext) {
  server.handle(agentsWatch, watchAgents);
  server.handle(terminalsWatch, watchTerminals);
  server.handle(terminalOutput, followOutput);
  server.handle(readOutput, ({ agentId, key, stream, endByte, maxBytes }) =>
    bridgeRequest<Chunk>(agentId, "read", { key, stream, endByte, maxBytes }),
  );
  server.handle(killTerminal, ({ agentId, key }) =>
    bridgeRequest<{ ok: boolean }>(agentId, "kill", { key }),
  );
  return () => agentsMonitor.stop();
}

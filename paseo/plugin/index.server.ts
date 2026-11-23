import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  agentsWatch,
  agentWatch,
  type Chunk,
  killTerminal,
  readOutput,
  subagentAbort,
  subagentByTheWay,
  subagentSend,
  subagentTranscript,
  terminalOutput,
} from "./shared/contracts";
import { bridgeRequest } from "./server/bridge";
import { agentsMonitor, followOutput, followTranscript, watchAgent, watchAgents } from "./server/handlers";

export default function contribute(server: PluginServerContext) {
  server.handle(agentsWatch, watchAgents);
  server.handle(agentWatch, watchAgent);
  server.handle(terminalOutput, followOutput);
  server.handle(subagentTranscript, followTranscript);
  server.handle(readOutput, ({ agentId, key, stream, endByte, maxBytes }) =>
    bridgeRequest<Chunk>(agentId, "read", { key, stream, endByte, maxBytes }),
  );
  server.handle(killTerminal, ({ agentId, key }) =>
    bridgeRequest<{ ok: boolean }>(agentId, "kill", { key }),
  );
  server.handle(subagentSend, ({ agentId, key, text }) =>
    bridgeRequest<{ ok: boolean }>(agentId, "subagents.send", { key, text }),
  );
  server.handle(subagentAbort, ({ agentId, key }) =>
    bridgeRequest<{ ok: boolean }>(agentId, "subagents.abort", { key }),
  );
  server.handle(subagentByTheWay, ({ agentId, prompt }) =>
    bridgeRequest<{ key: string }>(agentId, "subagents.btw", { prompt }),
  );
  return () => agentsMonitor.stop();
}

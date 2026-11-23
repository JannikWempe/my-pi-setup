import type { PluginClientContext } from "@getpaseo/plugin/client";
import { subagentByTheWay } from "./shared/contracts";
import { requestSelection, SUBAGENTS_PANEL, TERMINALS_PANEL } from "./client/format";
import { makeTerminalsPanel } from "./client/panel";
import { contributePills } from "./client/pill";
import { makeSubagentsPanel } from "./client/subagent-panel";

// Plugin slash commands take precedence over pi's own (TUI-only) commands of
// the same name, so these replace /ps, /subagents and /btw only inside Paseo.
export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addAgentPanel({
      id: TERMINALS_PANEL,
      title: "Terminals",
      icon: "SquareTerminal",
      Component: makeTerminalsPanel(client),
    }),
    client.addAgentPanel({
      id: SUBAGENTS_PANEL,
      title: "Subagents",
      icon: "Bot",
      Component: makeSubagentsPanel(client),
    }),
    client.addSlashCommand({
      name: "ps",
      description: "Show background terminals",
      argumentHint: "",
      context: "agent",
      onSubmit({ openPanel }) {
        openPanel(TERMINALS_PANEL);
      },
    }),
    client.addSlashCommand({
      name: "subagents",
      description: "Show, steer, and cancel subagents",
      argumentHint: "",
      context: "agent",
      onSubmit({ openPanel }) {
        openPanel(SUBAGENTS_PANEL);
      },
    }),
    client.addSlashCommand({
      name: "btw",
      description: "Ask a side question while the agent keeps working",
      argumentHint: "<question>",
      context: "agent",
      async onSubmit({ args, agent, rpc, openPanel }) {
        const prompt = args.trim();
        if (prompt) {
          const { key } = await rpc(subagentByTheWay, { agentId: agent.id, prompt });
          requestSelection(SUBAGENTS_PANEL, agent.id, key);
        }
        openPanel(SUBAGENTS_PANEL);
      },
    }),
    client.addCommandCenterItem({
      id: "open-terminals",
      title: "Background terminals",
      icon: "SquareTerminal",
      keywords: ["ps", "bg", "pi", "processes"],
      context: "agent",
      onSelect({ openPanel }) {
        openPanel(TERMINALS_PANEL);
      },
    }),
    client.addCommandCenterItem({
      id: "open-subagents",
      title: "Subagents",
      icon: "Bot",
      keywords: ["pi", "btw", "agents", "takeover"],
      context: "agent",
      onSelect({ openPanel }) {
        openPanel(SUBAGENTS_PANEL);
      },
    }),
    contributePills(client),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}

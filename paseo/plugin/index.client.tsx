import type { PluginClientContext } from "@getpaseo/plugin/client";
import { TerminalsPanel } from "./client/panel";
import { contributePills, PANEL_ID } from "./client/pill";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addAgentPanel({
      id: PANEL_ID,
      title: "Terminals",
      icon: "SquareTerminal",
      Component: TerminalsPanel,
    }),
    // Takes precedence over pi's own /ps (TUI-only overlay) inside Paseo.
    client.addSlashCommand({
      name: "ps",
      description: "Show background terminals",
      argumentHint: "",
      context: "agent",
      onSubmit({ openPanel }) {
        openPanel(PANEL_ID);
      },
    }),
    client.addCommandCenterItem({
      id: "open-terminals",
      title: "Background terminals",
      icon: "SquareTerminal",
      keywords: ["ps", "bg", "pi", "processes"],
      context: "agent",
      onSelect({ openPanel }) {
        openPanel(PANEL_ID);
      },
    }),
    contributePills(client),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}

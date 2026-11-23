import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { View } from "react-native";
import { agentsWatch } from "../shared/contracts";
import { pendingSelection, useConfirm, useNow } from "./format";
import { describeState, EmptyState, groupBySession, SectionHeader, TerminalRow, useKill, useTerminals } from "./terminals";

export const PANEL_ID = "terminals";

function pillLabel(running: number, total: number) {
  return running > 0 ? `${running} running` : `${total} terminal${total === 1 ? "" : "s"}`;
}

function makePopover(client: PluginClientContext) {
  return function TerminalsPopover(props: PluginButtonContentProps) {
    const agentId = props.context === "agent" ? props.agentId : "";
    const state = useTerminals(agentId);
    const confirm = useConfirm();
    const kill = useKill(agentId);
    const terminals = state.status === "ready" ? state.terminals : [];
    const now = useNow(terminals.some((t) => t.status === "running"));
    if (state.status !== "ready") return <EmptyState theme={props.theme} {...describeState(state)} />;
    const groups = groupBySession(state.sessions, state.terminals);
    if (groups.length === 0) return <EmptyState theme={props.theme} title="No background terminals" />;
    const open = (key: string | null) => {
      if (key) pendingSelection.set(agentId, key);
      props.close();
      client.openPanel(PANEL_ID, { workspaceId: props.workspaceId, agentId });
    };
    return (
      <View style={{ minWidth: 300, maxWidth: 420, paddingVertical: 4 }}>
        {groups.map(({ session, terminals: items }) => (
          <View key={session.sessionId}>
            {groups.length > 1 || session.kind !== "main" ? (
              <SectionHeader label={session.label} theme={props.theme} />
            ) : null}
            {items.map((terminal) => (
              <TerminalRow
                key={terminal.key}
                terminal={terminal}
                theme={props.theme}
                now={now}
                onPress={() => open(terminal.key)}
                onKill={kill}
                confirm={confirm}
              />
            ))}
          </View>
        ))}
      </View>
    );
  };
}

/** One composer pill per agent that currently has background terminals. */
export function contributePills(client: PluginClientContext) {
  const pills = new Map<string, { registration: PluginButtonRegistration; label: string }>();
  const Popover = makePopover(client);

  const handle = client.subscribe(agentsWatch, {}, ({ agents }) => {
    const seen = new Set<string>();
    for (const agent of agents) {
      if (agent.total === 0 || !agent.workspaceId) continue;
      seen.add(agent.agentId);
      const label = pillLabel(agent.running, agent.total);
      const existing = pills.get(agent.agentId);
      if (existing) {
        if (existing.label !== label) {
          existing.registration.update({ label });
          existing.label = label;
        }
        continue;
      }
      try {
        const registration = client.addComposerPill({
          id: "terminals",
          workspaceId: agent.workspaceId,
          agentId: agent.agentId,
          button: {
            title: "Background terminals",
            icon: "SquareTerminal",
            label,
            behavior: { kind: "popover", Content: Popover },
          },
        });
        pills.set(agent.agentId, { registration, label });
      } catch (error) {
        console.error("pi-bridge: failed to add pill", error);
      }
    }
    for (const [agentId, pill] of pills) {
      if (seen.has(agentId)) continue;
      pill.registration.remove();
      pills.delete(agentId);
    }
  });

  return () => {
    handle();
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
  };
}

import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { View } from "react-native";
import { agentsWatch } from "../shared/contracts";
import { requestSelection, SUBAGENTS_PANEL, TERMINALS_PANEL, useConfirm, useNow } from "./format";
import { PromptInput, SubagentRow, useSubagentActions } from "./subagents";
import { describeState, EmptyState, groupBySession, SectionHeader, TerminalRow, useKill, useAgentState } from "./terminals";

function countLabel(running: number, total: number, noun: string) {
  return running > 0 ? `${running} running` : `${total} ${noun}${total === 1 ? "" : "s"}`;
}

function opener(client: PluginClientContext, props: PluginButtonContentProps, panel: string) {
  const agentId = props.context === "agent" ? props.agentId : "";
  return (key?: string) => {
    if (key) requestSelection(panel, agentId, key);
    props.close();
    client.openPanel(panel, { workspaceId: props.workspaceId, agentId });
  };
}

function makeTerminalsPopover(client: PluginClientContext) {
  return function TerminalsPopover(props: PluginButtonContentProps) {
    const agentId = props.context === "agent" ? props.agentId : "";
    const state = useAgentState(agentId);
    const confirm = useConfirm();
    const kill = useKill(agentId);
    const terminals = state.status === "ready" ? state.terminals : [];
    const now = useNow(terminals.some((t) => t.status === "running"));
    if (state.status !== "ready") return <EmptyState theme={props.theme} {...describeState(state)} />;
    const groups = groupBySession(state.sessions, state.terminals);
    if (groups.length === 0) return <EmptyState theme={props.theme} title="No background terminals" />;
    const open = opener(client, props, TERMINALS_PANEL);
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

function makeSubagentsPopover(client: PluginClientContext) {
  return function SubagentsPopover(props: PluginButtonContentProps) {
    const agentId = props.context === "agent" ? props.agentId : "";
    const state = useAgentState(agentId);
    const confirm = useConfirm();
    const actions = useSubagentActions(agentId);
    const subagents = state.status === "ready" ? state.subagents : [];
    const now = useNow(subagents.some((s) => s.status === "running"));
    if (state.status !== "ready") return <EmptyState theme={props.theme} {...describeState(state)} />;
    const open = opener(client, props, SUBAGENTS_PANEL);
    return (
      <View style={{ minWidth: 320, maxWidth: 440, paddingVertical: 4, gap: 4 }}>
        <View style={{ paddingHorizontal: 8, paddingTop: 4 }}>
          <PromptInput
            theme={props.theme}
            placeholder="Ask a side question…"
            submitLabel="Ask"
            onSubmit={async (prompt) => {
              const key = await actions.btw(prompt);
              if (key) open(key);
              return key !== undefined;
            }}
          />
        </View>
        {subagents.map((sub) => (
          <SubagentRow
            key={sub.key}
            sub={sub}
            theme={props.theme}
            now={now}
            onPress={() => open(sub.key)}
            onCancel={actions.abort}
            confirm={confirm}
          />
        ))}
      </View>
    );
  };
}

interface PillSpec {
  id: string;
  title: string;
  icon: string;
  Content: ComponentType<PluginButtonContentProps>;
  label(agent: { running: number; total: number; subagentsRunning: number; subagentsTotal: number }): string | null;
}

/** Composer pills per agent: terminals and subagents, each only while it has any. */
export function contributePills(client: PluginClientContext) {
  const specs: PillSpec[] = [
    {
      id: "terminals",
      title: "Background terminals",
      icon: "SquareTerminal",
      Content: makeTerminalsPopover(client),
      label: (a) => (a.total > 0 ? countLabel(a.running, a.total, "terminal") : null),
    },
    {
      id: "subagents",
      title: "Subagents",
      icon: "Bot",
      Content: makeSubagentsPopover(client),
      label: (a) => (a.subagentsTotal > 0 ? countLabel(a.subagentsRunning, a.subagentsTotal, "subagent") : null),
    },
  ];
  const pills = new Map<string, { registration: PluginButtonRegistration; label: string }>();

  const handle = client.subscribe(agentsWatch, {}, ({ agents }) => {
    const seen = new Set<string>();
    for (const agent of agents) {
      if (!agent.workspaceId) continue;
      for (const spec of specs) {
        const label = spec.label(agent);
        if (label === null) continue;
        const id = `${spec.id}:${agent.agentId}`;
        seen.add(id);
        const existing = pills.get(id);
        if (existing) {
          if (existing.label !== label) {
            existing.registration.update({ label });
            existing.label = label;
          }
          continue;
        }
        try {
          const registration = client.addComposerPill({
            id: spec.id,
            workspaceId: agent.workspaceId,
            agentId: agent.agentId,
            button: { title: spec.title, icon: spec.icon, label, behavior: { kind: "popover", Content: spec.Content } },
          });
          pills.set(id, { registration, label });
        } catch (error) {
          console.error("pi-bridge: failed to add pill", error);
        }
      }
    }
    for (const [id, pill] of pills) {
      if (seen.has(id)) continue;
      pill.registration.remove();
      pills.delete(id);
    }
  });

  return () => {
    handle();
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
  };
}

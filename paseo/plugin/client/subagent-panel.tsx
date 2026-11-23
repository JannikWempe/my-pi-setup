import { type PluginAgentPanelProps, type PluginClientContext, useTabState } from "@getpaseo/plugin/client";
import { copyText, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import type { Session, Subagent, Terminal } from "../shared/contracts";
import {
  requestSelection,
  SUBAGENTS_PANEL,
  takeSelection,
  TERMINALS_PANEL,
  type Theme,
  useConfirm,
  useNow,
} from "./format";
import {
  CancelButton,
  PromptInput,
  SubagentRow,
  subagentMeta,
  subagentStatusColor,
  subagentStatusLabel,
  useSubagentActions,
} from "./subagents";
import { describeState, EmptyState, SectionHeader, useAgentState } from "./terminals";
import { TranscriptView } from "./transcript";

const tabSchema = z.object({ selected: z.string().nullable() });
type TabState = z.output<typeof tabSchema>;
const DEFAULT_TAB: TabState = { selected: null };

export function makeSubagentsPanel(client: PluginClientContext) {
  return function Panel(props: PluginAgentPanelProps) {
    return <SubagentsPanel {...props} client={client} />;
  };
}

function SubagentsPanel({
  theme,
  layout,
  params,
  tab,
  revision,
  workspaceId,
  client,
}: PluginAgentPanelProps & { client: PluginClientContext }) {
  const agentId = params.agentId;
  const state = useAgentState(agentId);
  const [tabState, setTabState] = useTabState(tab, tabSchema, DEFAULT_TAB);
  const confirm = useConfirm();
  const actions = useSubagentActions(agentId);
  const subagents = state.status === "ready" ? state.subagents : [];
  const now = useNow(subagents.some((s) => s.status === "running"));

  useEffect(() => {
    const requested = takeSelection(SUBAGENTS_PANEL, agentId);
    if (requested) setTabState({ selected: requested });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, revision]);

  const groups = useMemo(
    () =>
      [
        { label: "Subagents", items: subagents.filter((s) => s.origin === "model") },
        { label: "By the way", items: subagents.filter((s) => s.origin === "btw") },
      ].filter((g) => g.items.length > 0),
    [subagents],
  );

  const root = { flex: 1, backgroundColor: theme.colors.surface0 };
  if (state.status !== "ready") {
    return (
      <View style={[root, { justifyContent: "center" }]}>
        <EmptyState theme={theme} {...describeState(state)} />
      </View>
    );
  }

  const selected = subagents.find((s) => s.key === tabState.selected);
  const fallback = layout.compact ? undefined : (subagents.find((s) => s.status === "running") ?? subagents[0]);
  const shown = selected ?? fallback;

  const askByTheWay = async (prompt: string) => {
    const key = await actions.btw(prompt);
    if (key) setTabState({ selected: key });
    return key !== undefined;
  };

  const listView = (
    <View style={{ flex: 1 }}>
      <View style={{ padding: 8 }}>
        <PromptInput theme={theme} placeholder="Ask a side question…" submitLabel="Ask" onSubmit={askByTheWay} />
      </View>
      {subagents.length === 0 ? (
        <EmptyState
          theme={theme}
          title="No subagents"
          body="The agent spawns them with subagent_spawn. Side questions you ask above appear here too."
        />
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 8, paddingTop: 0 }}>
          {groups.map((group) => (
            <View key={group.label}>
              {groups.length > 1 ? <SectionHeader label={group.label} theme={theme} /> : null}
              {group.items.map((sub) => (
                <SubagentRow
                  key={sub.key}
                  sub={sub}
                  theme={theme}
                  now={now}
                  selected={sub.key === shown?.key}
                  onPress={() => setTabState({ selected: sub.key })}
                  onCancel={actions.abort}
                  confirm={confirm}
                />
              ))}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );

  const openTerminals = (terminal: Terminal) => {
    requestSelection(TERMINALS_PANEL, agentId, terminal.key);
    client.openPanel(TERMINALS_PANEL, { workspaceId, agentId });
  };

  const detail = shown ? (
    <Detail
      key={shown.key}
      agentId={agentId}
      sub={shown}
      terminals={childTerminals(shown, state.sessions, state.terminals)}
      onOpenTerminals={openTerminals}
      onBack={layout.compact ? () => setTabState({ selected: null }) : undefined}
      theme={theme}
      compact={layout.compact}
      now={now}
      actions={actions}
      confirm={confirm}
    />
  ) : (
    <EmptyState theme={theme} title="Select a subagent" />
  );

  if (layout.compact) return <View style={root}>{selected ? detail : listView}</View>;
  return (
    <View style={[root, { flexDirection: "row" }]}>
      <View style={{ width: 320, borderRightWidth: 1, borderRightColor: theme.colors.border }}>{listView}</View>
      <View style={{ flex: 1, minWidth: 0 }}>{detail}</View>
    </View>
  );
}

function childTerminals(sub: Subagent, sessions: Session[], terminals: Terminal[]) {
  const sessionIds = new Set(sessions.filter((s) => s.subagentKey === sub.key).map((s) => s.sessionId));
  return terminals.filter((t) => sessionIds.has(t.sessionId));
}

function Detail({
  agentId,
  sub,
  terminals,
  onOpenTerminals,
  onBack,
  theme,
  compact,
  now,
  actions,
  confirm,
}: {
  agentId: string;
  sub: Subagent;
  terminals: Terminal[];
  onOpenTerminals: (terminal: Terminal) => void;
  onBack?: () => void;
  theme: Theme;
  compact: boolean;
  now: number;
  actions: ReturnType<typeof useSubagentActions>;
  confirm: ReturnType<typeof useConfirm>;
}) {
  const toast = useToast();
  const [promptOpen, setPromptOpen] = useState(false);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  const runningTerminals = terminals.filter((t) => t.status === "running").length;

  return (
    <View style={{ flex: 1, padding: compact ? 10 : 16, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Back to subagents" onPress={onBack} hitSlop={8}>
            <Text style={{ color: theme.colors.accent, fontSize: 15 }}>‹ Back</Text>
          </Pressable>
        ) : null}
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: 16, fontWeight: "600" }}>
          {sub.title}
        </Text>
        <Text style={{ color: subagentStatusColor(sub, theme), fontSize: 13, fontWeight: "600" }}>
          {subagentStatusLabel(sub, now)}
        </Text>
        <CancelButton sub={sub} theme={theme} onCancel={actions.abort} confirm={confirm} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
        <Text style={muted}>
          {sub.id} · {subagentMeta(sub)} · {sub.turns} turn{sub.turns === 1 ? "" : "s"}
        </Text>
        {terminals.length > 0 ? (
          <Pressable accessibilityRole="button" onPress={() => onOpenTerminals(terminals[0]!)}>
            <Text style={{ color: theme.colors.accent, fontSize: 12 }}>
              {runningTerminals > 0 ? `${runningTerminals} running` : terminals.length} terminal
              {terminals.length === 1 ? "" : "s"} ›
            </Text>
          </Pressable>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={promptOpen ? "Collapse prompt" : "Expand prompt"}
        onPress={() => setPromptOpen(!promptOpen)}
        onLongPress={() =>
          copyText(sub.prompt).then(
            () => toast.show("Copied prompt"),
            () => toast.error("Copy failed"),
          )
        }
        style={{ backgroundColor: theme.colors.surface1, borderRadius: 6, padding: 8 }}
      >
        <Text numberOfLines={promptOpen ? undefined : 2} selectable={promptOpen} style={{ color: theme.colors.foreground, fontSize: 13 }}>
          <Text style={{ fontWeight: "600" }}>Task: </Text>
          {sub.prompt}
        </Text>
      </Pressable>

      <View style={{ flex: 1, minHeight: 0, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
        <TranscriptView agentId={agentId} subagentKey={sub.key} theme={theme} compact={compact} />
      </View>

      <PromptInput
        theme={theme}
        multiline
        placeholder={sub.status === "running" ? "Steer this subagent…" : "Send a follow-up…"}
        submitLabel={sub.status === "running" ? "Steer" : "Send"}
        onSubmit={(text) => actions.send(sub, text)}
      />
    </View>
  );
}

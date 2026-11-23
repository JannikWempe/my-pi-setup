import { useSubscription } from "@getpaseo/plugin/client";
import { FlatList, Markdown } from "@getpaseo/plugin/client/ui";
import { useCallback, useRef, useState } from "react";
import {
  type FlatList as NativeFlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Text,
  View,
} from "react-native";
import { subagentTranscript, type TranscriptItem, type TranscriptLive } from "../shared/contracts";
import { MONO, type Theme } from "./format";

interface Transcript {
  /** Bumped on reset so list keys don't collide across histories. */
  generation: number;
  items: TranscriptItem[];
  omitted: boolean;
  live?: TranscriptLive;
}

/** Keyed by subagent key from the parent, so it remounts per subagent. */
export function TranscriptView({
  agentId,
  subagentKey,
  theme,
  compact,
}: {
  agentId: string;
  subagentKey: string;
  theme: Theme;
  compact: boolean;
}) {
  const transcript = useRef<Transcript>({ generation: 0, items: [], omitted: false });
  const [version, setVersion] = useState(0);
  const [gone, setGone] = useState(false);
  const [following, setFollowing] = useState(true);
  const list = useRef<NativeFlatList<TranscriptItem> | null>(null);

  const subscription = useSubscription(subagentTranscript, { agentId, key: subagentKey }, (event) => {
    if (event.type === "gone") {
      setGone(true);
      return;
    }
    const current = transcript.current;
    transcript.current = event.reset
      ? { generation: current.generation + 1, items: event.items, omitted: event.omitted, live: event.live }
      : { ...current, items: event.items.length ? [...current.items, ...event.items] : current.items, live: event.live };
    setGone(false);
    setVersion((v) => v + 1);
  });

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    setFollowing(contentSize.height - (contentOffset.y + layoutMeasurement.height) < 32);
  }, []);

  const { items, live, omitted, generation } = transcript.current;
  const pad = compact ? 8 : 12;

  let status: string | null = null;
  if (subscription.status === "error") status = subscription.error.message;
  else if (gone) status = "This subagent is no longer available.";
  else if (!live) status = "Loading transcript…";

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <FlatList
        ref={list}
        data={items}
        extraData={version}
        keyExtractor={(_item, index) => `${generation}:${index}`}
        ListHeaderComponent={
          omitted ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, paddingBottom: 8 }}>
              Earlier messages are not shown.
            </Text>
          ) : null
        }
        ListEmptyComponent={
          status ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{status}</Text> : null
        }
        renderItem={({ item }) => <Item item={item} theme={theme} />}
        ListFooterComponent={live ? <Live live={live} theme={theme} /> : null}
        onScroll={onScroll}
        scrollEventThrottle={64}
        onContentSizeChange={() => {
          if (following) list.current?.scrollToEnd({ animated: false });
        }}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: pad, gap: 10 }}
      />
      {!following && items.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Jump to latest"
          onPress={() => {
            setFollowing(true);
            list.current?.scrollToEnd({ animated: true });
          }}
          style={{
            position: "absolute",
            right: 12,
            bottom: 12,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 14,
            backgroundColor: theme.colors.accent,
          }}
        >
          <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>↓ Latest</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Item({ item, theme }: { item: TranscriptItem; theme: Theme }) {
  switch (item.kind) {
    case "user":
      return (
        <View
          style={{
            alignSelf: "flex-end",
            maxWidth: "90%",
            backgroundColor: theme.colors.surface2,
            borderRadius: 10,
            paddingHorizontal: 12,
            paddingVertical: 8,
          }}
        >
          <Text selectable style={{ color: theme.colors.foreground, fontSize: 14 }}>
            {item.text}
          </Text>
        </View>
      );
    case "toolResult":
      return (
        <ToolLine
          theme={theme}
          prefix="↳"
          name={item.name}
          text={item.outputPreview ?? (item.isError ? "error" : "done")}
          error={item.isError}
        />
      );
    case "assistant":
      return (
        <View style={{ gap: 6 }}>
          {item.parts.map((part, index) =>
            part.type === "text" ? (
              part.text.trim() ? (
                <Markdown key={index}>{part.text}</Markdown>
              ) : null
            ) : part.type === "thinking" ? (
              <Thinking key={index} text={part.redacted ? "(redacted)" : part.text} theme={theme} />
            ) : (
              <ToolLine key={index} theme={theme} prefix="▸" name={part.name} text={part.argsPreview} />
            ),
          )}
        </View>
      );
  }
}

function ToolLine({
  theme,
  prefix,
  name,
  text,
  error,
  running,
}: {
  theme: Theme;
  prefix: string;
  name: string;
  text?: string;
  error?: boolean;
  running?: boolean;
}) {
  return (
    <Text
      numberOfLines={2}
      selectable
      style={{ fontFamily: MONO, fontSize: 12, color: error ? theme.colors.statusDanger : theme.colors.foregroundMuted }}
    >
      <Text style={{ color: running ? theme.colors.statusWarning : undefined }}>{prefix} </Text>
      <Text style={{ color: error ? theme.colors.statusDanger : theme.colors.foreground, fontWeight: "600" }}>{name}</Text>
      {text ? ` ${text}` : ""}
    </Text>
  );
}

function Thinking({ text, theme, live }: { text: string; theme: Theme; live?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  const shown = open ? text : text.trim().split("\n").slice(-2).join(" ").slice(-240);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Toggle thinking" onPress={() => setOpen(!open)}>
      <Text selectable={open} style={{ color: theme.colors.foregroundMuted, fontSize: 13, fontStyle: "italic" }}>
        {live ? "Thinking… " : "Thought: "}
        {shown}
        {open ? "" : " ›"}
      </Text>
    </Pressable>
  );
}

function Live({ live, theme }: { live: TranscriptLive; theme: Theme }) {
  const running = live.liveTools.filter((t) => !t.done);
  return (
    <View style={{ gap: 6, paddingTop: 4 }}>
      {live.liveAssistant?.thinking ? <Thinking text={live.liveAssistant.thinking} theme={theme} live /> : null}
      {live.liveAssistant?.text.trim() ? <Markdown>{live.liveAssistant.text}</Markdown> : null}
      {running.map((tool) => (
        <View key={tool.toolId} style={{ gap: 2 }}>
          <ToolLine theme={theme} prefix="⋯" name={tool.name} text={tool.argsPreview} running />
          {tool.outputPreview ? (
            <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 11, color: theme.colors.foregroundMuted }}>
              {"  "}
              {tool.outputPreview}
            </Text>
          ) : null}
        </View>
      ))}
      {live.status === "running" && !live.liveAssistant?.text && running.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Working…</Text>
      ) : null}
      {live.status === "error" && live.errorText ? (
        <Text selectable style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
          {live.errorText}
        </Text>
      ) : null}
      {live.queued.map((q, index) => (
        <Text key={index} numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          Queued ({q.kind}): {q.text}
        </Text>
      ))}
    </View>
  );
}

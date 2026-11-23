import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { FlatList } from "@getpaseo/plugin/client/ui";
import { useCallback, useRef, useState } from "react";
import {
  type FlatList as NativeFlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Text,
  View,
} from "react-native";
import { type Chunk, readOutput, type Stream, terminalOutput } from "../shared/contracts";
import { AnsiParser, type Line } from "./ansi";
import { ansiColor, MONO, type Theme } from "./format";

const TAIL_BYTES = 128 * 1024;
const PAGE_BYTES = 256 * 1024;
/** Raw text kept for re-parsing when earlier output is prepended. */
const MAX_RAW_CHARS = 4 * 1024 * 1024;

interface Buffer {
  raw: string;
  startByte: number;
  endByte: number;
  lostBefore: boolean;
  parser: AnsiParser;
  skipped: boolean;
}

function freshBuffer(chunk: Chunk, skipped = false): Buffer {
  const parser = new AnsiParser();
  parser.feed(chunk.text);
  return {
    raw: chunk.text,
    startByte: chunk.startByte,
    endByte: chunk.endByte,
    lostBefore: chunk.lostBefore,
    parser,
    skipped,
  };
}

/** Keyed by `${agentId}:${key}:${stream}` from the parent, so it remounts per stream. */
export function OutputView({
  agentId,
  terminalKey,
  stream,
  theme,
  compact,
}: {
  agentId: string;
  terminalKey: string;
  stream: Stream;
  theme: Theme;
  compact: boolean;
}) {
  const buffer = useRef<Buffer | null>(null);
  const [version, setVersion] = useState(0);
  const [gone, setGone] = useState(false);
  const [following, setFollowing] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const list = useRef<NativeFlatList<Line> | null>(null);
  const read = useRpc(readOutput);

  const subscription = useSubscription(
    terminalOutput,
    { agentId, key: terminalKey, stream, tailBytes: TAIL_BYTES },
    (event) => {
      if (event.type === "gone") {
        setGone(true);
        return;
      }
      const { chunk } = event;
      const current = buffer.current;
      if (!current) buffer.current = freshBuffer(chunk);
      else if (chunk.startByte !== current.endByte) buffer.current = freshBuffer(chunk, true);
      else {
        current.parser.feed(chunk.text);
        current.raw += chunk.text;
        current.endByte = chunk.endByte;
        if (current.raw.length > MAX_RAW_CHARS) {
          // Stop supporting "load earlier" beyond this point; keep parsing.
          current.raw = current.raw.slice(-MAX_RAW_CHARS);
          current.lostBefore = true;
        }
      }
      setVersion((v) => v + 1);
    },
  );

  const loadEarlier = useCallback(async () => {
    const current = buffer.current;
    if (!current || current.startByte === 0 || loadingEarlier) return;
    setLoadingEarlier(true);
    setFollowing(false);
    try {
      const chunk = await read({
        agentId,
        key: terminalKey,
        stream,
        endByte: current.startByte,
        maxBytes: PAGE_BYTES,
      });
      const latest = buffer.current;
      if (!latest || chunk.endByte !== latest.startByte) return;
      const raw = chunk.text + latest.raw;
      const parser = new AnsiParser(50_000);
      parser.feed(raw);
      buffer.current = {
        ...latest,
        raw,
        startByte: chunk.startByte,
        lostBefore: chunk.lostBefore,
        parser,
      };
      setVersion((v) => v + 1);
    } catch {
      // Leave the view as is.
    } finally {
      setLoadingEarlier(false);
    }
  }, [agentId, terminalKey, stream, read, loadingEarlier]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const fromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    setFollowing(fromBottom < 24);
  }, []);

  const current = buffer.current;
  const lines = current?.parser.all() ?? [];
  const fontSize = compact ? 11 : 12;

  const header = current ? (
    <View style={{ paddingBottom: 6, gap: 4 }}>
      {current.skipped ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: 12 }}>
          … output arrived faster than it could be shown; skipped ahead …
        </Text>
      ) : null}
      {current.startByte > 0 && !current.lostBefore ? (
        <Pressable accessibilityRole="button" onPress={loadEarlier}>
          <Text style={{ color: theme.colors.accent, fontSize: 12 }}>
            {loadingEarlier ? "Loading…" : "Load earlier output"}
          </Text>
        </Pressable>
      ) : null}
      {current.lostBefore ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Earlier output is not available.</Text>
      ) : null}
    </View>
  ) : null;

  let status: string | null = null;
  if (subscription.status === "error") status = subscription.error.message;
  else if (!current && !gone) status = "Loading output…";
  else if (current && lines.length === 0) status = `No ${stream} output.`;
  if (gone && !current) status = "This terminal is no longer available.";

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <FlatList
        ref={list}
        data={lines}
        extraData={version}
        keyExtractor={(_line, index) => String((current?.parser.droppedLines ?? 0) + index)}
        ListHeaderComponent={header}
        ListEmptyComponent={
          status ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{status}</Text> : null
        }
        renderItem={({ item }) => <OutputLine line={item} theme={theme} fontSize={fontSize} />}
        onScroll={onScroll}
        scrollEventThrottle={64}
        onContentSizeChange={() => {
          if (following) list.current?.scrollToEnd({ animated: false });
        }}
        initialNumToRender={60}
        windowSize={11}
        style={{ flex: 1, backgroundColor: theme.colors.surface1, borderRadius: 8 }}
        contentContainerStyle={{ padding: compact ? 8 : 12 }}
      />
      {!following && lines.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Jump to latest output"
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

function OutputLine({ line, theme, fontSize }: { line: Line; theme: Theme; fontSize: number }) {
  return (
    <Text
      selectable
      style={{ color: theme.colors.foreground, fontFamily: MONO, fontSize, lineHeight: Math.round(fontSize * 1.45) }}
    >
      {line.length === 0
        ? " "
        : line.map((span, i) => (
            <Text
              key={i}
              style={{
                color: ansiColor(span.style.fg, theme),
                fontWeight: span.style.bold ? "700" : undefined,
                fontStyle: span.style.italic ? "italic" : undefined,
                textDecorationLine: span.style.underline ? "underline" : undefined,
                opacity: span.style.dim ? 0.65 : undefined,
              }}
            >
              {span.text}
            </Text>
          ))}
    </Text>
  );
}

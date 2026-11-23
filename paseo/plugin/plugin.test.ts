// Run: node --test --experimental-strip-types plugin.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { AnsiParser } from "./client/ansi.ts";

const text = (parser: AnsiParser) => parser.all().map((line) => line.map((s) => s.text).join(""));

test("SGR colors become styled spans and reset", () => {
  const parser = new AnsiParser();
  parser.feed("\x1b[31;1merror\x1b[0m: boom\n");
  const [line] = parser.all();
  assert.deepEqual(line, [
    { text: "error", style: { fg: "red", bold: true } },
    { text: ": boom", style: {} },
  ]);
});

test("escape sequences split across chunks are buffered", () => {
  const parser = new AnsiParser();
  parser.feed("a\x1b[3");
  parser.feed("2mb\x1b[0m\n");
  assert.deepEqual(parser.all()[0], [
    { text: "a", style: {} },
    { text: "b", style: { fg: "green" } },
  ]);
});

test("carriage return overwrites the line; CRLF and split CR/LF end it", () => {
  const parser = new AnsiParser();
  parser.feed("10%\r50%\r100%\r");
  parser.feed("\ndone\r\nnext");
  assert.deepEqual(text(parser), ["100%", "done", "next"]);
});

test("OSC and cursor sequences are dropped; maxLines trims the head", () => {
  const parser = new AnsiParser(2);
  parser.feed("\x1b]0;title\x07a\x1b[2K\n b\nc\n");
  assert.deepEqual(text(parser), [" b", "c"]);
  assert.equal(parser.droppedLines, 1);
});

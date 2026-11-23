/**
 * Incremental ANSI → styled spans parser for terminal output.
 * Handles SGR colors/bold/dim, drops other escape sequences, and treats a
 * bare carriage return as "overwrite the current line" (progress bars).
 */

export type AnsiColor =
  | "black"
  | "red"
  | "green"
  | "yellow"
  | "blue"
  | "magenta"
  | "cyan"
  | "white"
  | "gray"
  | `#${string}`;

export interface Style {
  fg?: AnsiColor;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export interface Span {
  text: string;
  style: Style;
}

export type Line = Span[];

const BASIC: AnsiColor[] = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

function color256(n: number): AnsiColor | undefined {
  if (n < 8) return BASIC[n];
  if (n < 16) return n === 8 ? "gray" : BASIC[n - 8];
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `#${v.toString(16).padStart(2, "0").repeat(3)}`;
  }
  const i = n - 16;
  const level = (x: number) => (x === 0 ? 0 : 55 + x * 40);
  const hex = (x: number) => level(x).toString(16).padStart(2, "0");
  return `#${hex(Math.floor(i / 36))}${hex(Math.floor(i / 6) % 6)}${hex(i % 6)}`;
}

function applySgr(style: Style, params: number[]): Style {
  let next = { ...style };
  if (params.length === 0) params = [0];
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    if (p === 0) next = {};
    else if (p === 1) next.bold = true;
    else if (p === 2) next.dim = true;
    else if (p === 3) next.italic = true;
    else if (p === 4) next.underline = true;
    else if (p === 22) {
      next.bold = false;
      next.dim = false;
    } else if (p === 23) next.italic = false;
    else if (p === 24) next.underline = false;
    else if (p >= 30 && p <= 37) next.fg = BASIC[p - 30];
    else if (p === 39) next.fg = undefined;
    else if (p >= 90 && p <= 97) next.fg = p === 90 ? "gray" : BASIC[p - 90];
    else if (p === 38) {
      if (params[i + 1] === 5 && params[i + 2] !== undefined) {
        next.fg = color256(params[i + 2]!);
        i += 2;
      } else if (params[i + 1] === 2 && params[i + 4] !== undefined) {
        const hex = (x: number) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, "0");
        next.fg = `#${hex(params[i + 2]!)}${hex(params[i + 3]!)}${hex(params[i + 4]!)}`;
        i += 4;
      }
    } else if (p === 48) {
      // Backgrounds are ignored; skip their arguments.
      if (params[i + 1] === 5) i += 2;
      else if (params[i + 1] === 2) i += 4;
    }
  }
  return next;
}

export class AnsiParser {
  /** Completed lines. */
  lines: Line[] = [];
  /** Lines dropped from the head to respect maxLines. */
  droppedLines = 0;
  private current: Line = [];
  private style: Style = {};
  private pending = "";
  private readonly maxLines: number;

  constructor(maxLines = 10_000) {
    this.maxLines = maxLines;
  }

  /** The completed lines plus the in-progress one (if non-empty). */
  all(): Line[] {
    return this.current.length > 0 ? [...this.lines, this.current] : this.lines;
  }

  private pushText(text: string) {
    if (!text) return;
    const last = this.current[this.current.length - 1];
    if (last && sameStyle(last.style, this.style)) last.text += text;
    else this.current.push({ text, style: this.style });
  }

  private endLine() {
    this.lines.push(this.current);
    this.current = [];
    if (this.lines.length > this.maxLines) {
      const drop = this.lines.length - this.maxLines;
      this.lines.splice(0, drop);
      this.droppedLines += drop;
    }
  }

  feed(input: string) {
    const text = this.pending + input;
    this.pending = "";
    let plainStart = 0;
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "\n" || ch === "\r" || ch === "\x1b" || ch === "\t" || ch < " ") {
        this.pushText(text.slice(plainStart, i));
        if (ch === "\n") {
          this.endLine();
          i++;
        } else if (ch === "\r") {
          if (i + 1 >= text.length) {
            this.pending = "\r";
            return;
          }
          if (text[i + 1] === "\n") {
            this.endLine();
            i += 2;
          } else {
            this.current = [];
            i++;
          }
        } else if (ch === "\t") {
          this.pushText("    ");
          i++;
        } else if (ch === "\x1b") {
          const consumed = this.escape(text, i);
          if (consumed === 0) {
            this.pending = text.slice(i);
            return;
          }
          i += consumed;
        } else {
          i++; // Other control characters are dropped.
        }
        plainStart = i;
        continue;
      }
      i++;
    }
    this.pushText(text.slice(plainStart));
  }

  /** Length of the escape sequence at `i`, or 0 when it is incomplete. */
  private escape(text: string, i: number): number {
    const next = text[i + 1];
    if (next === undefined) return 0;
    if (next === "[") {
      let j = i + 2;
      while (j < text.length && !/[\x40-\x7e]/.test(text[j]!)) j++;
      if (j >= text.length) return text.length - i > 64 ? text.length - i : 0;
      if (text[j] === "m") {
        const params = text
          .slice(i + 2, j)
          .split(/[;:]/)
          .filter((p) => p !== "")
          .map(Number)
          .filter((n) => Number.isFinite(n));
        this.style = applySgr(this.style, params);
      }
      return j - i + 1;
    }
    if (next === "]") {
      // OSC: terminated by BEL or ESC \.
      for (let j = i + 2; j < text.length; j++) {
        if (text[j] === "\x07") return j - i + 1;
        if (text[j] === "\x1b" && text[j + 1] === "\\") return j - i + 2;
      }
      return text.length - i > 4096 ? text.length - i : 0;
    }
    return 2;
  }
}

function sameStyle(a: Style, b: Style) {
  return (
    a.fg === b.fg &&
    !!a.bold === !!b.bold &&
    !!a.dim === !!b.dim &&
    !!a.italic === !!b.italic &&
    !!a.underline === !!b.underline
  );
}

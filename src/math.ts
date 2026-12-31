// Math in questions is LaTeX inside \( \) (inline) or \[ \] (display). Models are told so and often write
// plain text instead: "O(n^2)", "T(n)=2T(n/2)+n", "v₁", "$x^2$", or LaTeX with no delimiters.
// normalizeMath rewrites those into the one form every client typesets. It is deterministic and idempotent,
// and it leaves code (max_tokens, 2 ** 3, `backticks`), prices and units alone.
//
// It never changes meaning: sameContent() checks that the letters and digits of a text are the same, in the
// same order, before and after, and every caller keeps the original when they are not.

import { COMMANDS, GREEK, LOWERED, RAISED, expression, groupEnd, isBareFormula, isExpression, repairEscapes, spellSymbols, wrapFormulas } from "./formula";

const SYMBOL: Record<string, string> = {
  "≤": "\\le ", "≥": "\\ge ", "≠": "\\ne ", "≈": "\\approx ", "×": "\\times ", "·": "\\cdot ", "−": "-", "∞": "\\infty ", "∈": "\\in ",
  ℝ: "\\mathbb{R}", ℕ: "\\mathbb{N}", ℤ: "\\mathbb{Z}", ℚ: "\\mathbb{Q}", "∑": "\\sum ", "√": "\\sqrt ",
};
const UP = Object.keys(RAISED).join("");
const DOWN = Object.keys(LOWERED).join("");
const FUNCTIONS = new Set(["log", "lg", "ln", "sqrt", "min", "max"]);
const HEADS = new Set(["O", "Θ", "Ω", "o", "ω"]);

type Kind = "var" | "num" | "coef" | "op" | "open" | "close" | "comma" | "dots" | "space" | "func" | "tex" | "brace" | "sym" | "bar" | "word" | "other";
type Token = { kind: Kind; text: string; trigger?: boolean };

const TOKEN = new RegExp(
  [
    String.raw`(?<tex>\\(?:[A-Za-z]+|[{}|,;!% ]))`,
    String.raw`(?<ident>[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+|[A-Za-z]+\d[A-Za-z0-9]*|[A-Za-z]_\{[^{}]*\})`,
    String.raw`(?<letters>[A-Za-z]+(?:['’][A-Za-z]+)?)`,
    String.raw`(?<num>\d+(?:[.,]\d+)*)`,
    String.raw`(?<greek>[α-ωΓΔΘΛΣΦΨΩ])`,
    String.raw`(?<script>[${UP}]+|[${DOWN}]+)`,
    String.raw`(?<code>\*\*|<=|>=|==|!=|&&|\|\||->|=>|\+\+|--|\+=|-=|[*%&~\\])`,
    String.raw`(?<dots>…|\.\.\.)`,
    String.raw`(?<op>[-+−/=<>^!]|[≤≥≠≈×·∈])`,
    String.raw`(?<sym>[ℝℕℤℚ∞∑√])`,
    String.raw`(?<space>[ \t]+)`,
    String.raw`(?<other>[\s\S])`,
  ].join("|"),
  "gu",
);

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const g = m.groups!;
    const t = m[0];
    if (g.tex) out.push({ kind: "other", text: t }); // formula.ts has already taken what is LaTeX.
    else if (g.ident) {
      // x_i and v_1 are variables with a subscript. top_p, max_tokens, n_ctx and log2 are not.
      const sub = t.match(/^([A-Za-z])_([A-Za-z0-9]|\{[^{}]*\})$/);
      const based = t.match(/^(log|lg)(2|10)$/);
      if (sub) out.push({ kind: "var", text: t, trigger: true });
      else if (based) out.push({ kind: "func", text: t });
      else out.push({ kind: "word", text: t });
    } else if (g.letters) out.push({ kind: t.length === 1 ? "var" : FUNCTIONS.has(t) ? "func" : "word", text: t });
    else if (g.num) out.push({ kind: "num", text: t });
    else if (g.greek) out.push({ kind: "var", text: t });
    else if (g.script) out.push({ kind: "op", text: t, trigger: ["var", "num", "close", "sym"].includes(out[out.length - 1]?.kind ?? "") });
    else if (g.code) out.push({ kind: "other", text: t });
    else if (g.dots) out.push({ kind: "dots", text: t });
    else if (g.op) out.push({ kind: "op", text: t });
    else if (g.sym) out.push({ kind: "sym", text: t });
    else if (g.space) out.push({ kind: "space", text: t });
    else if (t === "(") out.push({ kind: "open", text: t });
    else if (t === ")") out.push({ kind: "close", text: t });
    else if (t === ",") out.push({ kind: "comma", text: t });
    else if (t === "{" || t === "}") out.push({ kind: "brace", text: t });
    else if (t === "|") out.push({ kind: "bar", text: t });
    else out.push({ kind: "other", text: t });
  }
  // "2n" and "100n": a number glued to n is a coefficient. "4k tokens", "2x faster" and "1500m" are words.
  for (let i = 0; i + 1 < out.length; i++) {
    const a = out[i]!, b = out[i + 1]!;
    if (a.kind === "num" && b.kind === "var" && b.text === "n" && out[i + 2]?.kind !== "var") b.kind = "coef";
    else if (a.kind === "num" && (b.kind === "var" || b.kind === "word") && /^[A-Za-zΑ-ω]/.test(b.text) && !/^[α-ω]$/.test(b.text)) {
      // A unit or suffix glued to a number: 10k, 5μs, 3D, 2x.
      // 2T(n/2) is a coefficient on a function, so it stays a variable.
      if (b.kind === "var" && b.text.length === 1 && b.text !== "n" && out[i + 2]?.kind !== "open") b.kind = "word";
    }
  }
  return out;
}

const isAtom = (t: Token | undefined) => !!t && (t.kind === "var" || t.kind === "num" || t.kind === "coef" || t.kind === "sym");
const ATOM_END = new Set<Kind>(["var", "num", "coef", "close", "sym", "brace"]);
const ATOM_START = new Set<Kind>(["var", "num", "coef", "open", "sym", "func", "tex"]);

/** Marks the tokens that show a formula is here. */
function markTriggers(tokens: Token[], variables: ReadonlySet<string> | null) {
  const next = (i: number) => (tokens[i + 1]?.kind === "space" ? i + 2 : i + 1);
  const prev = (i: number) => (tokens[i - 1]?.kind === "space" ? i - 2 : i - 1);
  tokens.forEach((t, i) => {
    const before = tokens[i - 1], after = tokens[i + 1];
    // n^2, 2^31, (a+b)^2. Not "a ^ b", which is code.
    if (t.text === "^" && before && ATOM_END.has(before.kind) && after && (isAtom(after) || after.kind === "open" || after.kind === "brace")) t.trigger = true;
    if (t.kind === "var") {
      // O(n), Θ(n log n), and f(n) = …
      if (after?.kind === "open") {
        const close = matching(tokens, i + 1);
        if (close > 0 && mathInside(tokens, i + 2, close)) {
          if (HEADS.has(t.text)) t.trigger = true;
          else if (tokens[next(close)]?.text === "=" && isSingleArgument(tokens, i + 2, close)) t.trigger = true;
        }
      }
      // A Greek letter standing alone, or glued to one variable (ΔW). μ is left out: it is usually a unit.
      if (/^[α-ωΓΔΘΛΣΦΨ]$/u.test(t.text) && t.text !== "μ" && before?.kind !== "num" && before?.kind !== "var" && before?.kind !== "word" && after?.kind !== "word") t.trigger = true;
      if (variables?.has(t.text)) {
        // n − 1, n/2, 2n + 1: a known variable in a sum, difference or quotient.
        const a = tokens[prev(i)], b = tokens[next(i)];
        const plus = (op: Token | undefined) => !!op && op.kind === "op" && /^[-+−/×·]$/.test(op.text);
        if ((plus(b) && isAtom(tokens[next(next(i))])) || (plus(a) && isAtom(tokens[prev(prev(i))]) && tokens[prev(prev(i))]!.kind !== "num")) t.trigger = true;
      }
    }
    if (t.kind === "coef" && variables?.has(t.text)) t.trigger = true;
    if (t.kind === "func") {
      // log n, log2(n), log₂ n, sqrt(n). "the log a user sees" is not one.
      const arg = tokens[next(i)];
      const based = after?.kind === "op" && [...after.text].every((c) => c in LOWERED);
      if (based || /\d$/.test(t.text)) t.trigger = true;
      else if (arg?.kind === "open" && after === arg) {
        const close = matching(tokens, i + 1);
        if (close > 0 && mathInside(tokens, i + 2, close)) t.trigger = true;
      } else if (t.text !== "min" && t.text !== "max" && arg && (arg.kind === "var" || arg.kind === "coef") && /^[b-hj-z]$|^[A-Z]$/.test(arg.text) && tokens[next(i) + 1]?.kind !== "word" && tokens[next(next(i))]?.kind !== "var") t.trigger = true;
    }
    if (t.kind === "sym" && t.text !== "∞") t.trigger = true;
  });
}

/** The index of the bracket that closes the one at `open`, or -1. */
function matching(tokens: Token[], open: number) {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i]!.kind === "open") depth++;
    else if (tokens[i]!.kind === "close" && --depth === 0) return i;
  }
  return -1;
}
/** Whether everything between two brackets is math: no prose words, and not empty. */
function mathInside(tokens: Token[], from: number, to: number) {
  if (to <= from) return false;
  for (let i = from; i < to; i++) {
    const t = tokens[i]!;
    if (t.kind === "word" && !/^[nmkdhbVENM]{2}$/.test(t.text)) return false;
    if (t.kind === "other" && t.text !== "*") return false;
  }
  return true;
}
const isSingleArgument = (tokens: Token[], from: number, to: number) => to - from <= 5;

/** Whether a token can be part of a formula. */
function mathy(tokens: Token[], i: number, depth: number) {
  const t = tokens[i]!;
  switch (t.kind) {
    case "var": case "num": case "coef": case "op": case "open": case "close": case "func": case "tex": case "sym": case "dots":
      return true;
    case "comma":
      return depth > 0;
    case "brace":
      return tokens[i - 1]?.text === "^" || tokens[i - 1]?.text === "_" || depth > 0;
    case "bar":
      return depth > 0;
    case "word":
      return depth > 0 && /^[nmkdhbVENM]{2}$/.test(t.text);
    case "other":
      return t.text === "*" && depth > 0;
    default:
      return false;
  }
}

/** Grows a formula out from a trigger token. Returns the first and last token of it. */
function grow(tokens: Token[], at: number): [number, number] {
  // A trigger inside brackets that hold nothing but math takes the whole group: (v₁, v₂, …, vₙ).
  let low = at, high = at;
  for (;;) {
    let open = -1, d = 0;
    for (let i = low - 1; i >= 0; i--) {
      if (tokens[i]!.kind === "close") d++;
      else if (tokens[i]!.kind === "open" && d-- === 0) {
        open = i;
        break;
      }
    }
    const close = open < 0 ? -1 : matching(tokens, open);
    if (open < 0 || close < high || !mathInside(tokens, open + 1, close)) break;
    low = open;
    high = close;
  }
  // To the right, tracking brackets opened inside the run.
  let end = high, depth = 0, braces = 0;
  const step = (i: number) => {
    const t = tokens[i]!;
    if (t.kind === "open") depth++;
    if (t.kind === "close") depth--;
    if (t.kind === "brace") braces += t.text === "{" ? 1 : -1;
  };
  if (low === high) step(at);
  for (let i = high + 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === "space") {
      const a = tokens[i - 1], b = tokens[i + 1];
      if (!b || !mathy(tokens, i + 1, depth + braces)) break;
      // Two things side by side with no operator between them are prose, except around a function name (n log n).
      const juxtaposed = a && ATOM_END.has(a.kind) && ATOM_START.has(b.kind) && b.kind !== "open";
      if (juxtaposed && depth + braces <= 0 && a.kind !== "func" && b.kind !== "func" && !isTimes(tokens, i - 1) && !isTimes(tokens, i + 1)) break;
      continue;
    }
    if (!mathy(tokens, i, depth + braces)) break;
    if (t.kind === "close" && depth === 0) {
      // A closing bracket with no opener in the run: take it only if its opener sits just to the left.
      break;
    }
    step(i);
    end = i;
  }
  // To the left.
  let start = low;
  depth = 0;
  for (let i = low - 1; i >= 0; i--) {
    const t = tokens[i]!;
    if (t.kind === "space") {
      const a = tokens[i - 1], b = tokens[i + 1]!;
      if (!a || !mathy(tokens, i - 1, depth)) break;
      const juxtaposed = ATOM_END.has(a.kind) && ATOM_START.has(b.kind) && b.kind !== "open";
      if (juxtaposed && depth <= 0 && a.kind !== "func" && b.kind !== "func" && !isTimes(tokens, i - 1) && !isTimes(tokens, i + 1)) break;
      if (a.kind === "comma" || a.kind === "dots") break;
      continue;
    }
    if (!mathy(tokens, i, depth)) break;
    if (t.kind === "close") depth++;
    if (t.kind === "open") {
      if (depth === 0 && !closesWithin(tokens, i, end)) break;
      depth--;
    }
    start = i;
  }
  return trim(tokens, start, end);
}
/** The x in "2.15 x 10^9", which means times. */
const isTimes = (tokens: Token[], i: number) =>
  tokens[i]?.text === "x" && tokens[i - 1]?.kind === "space" && tokens[i - 2]?.kind === "num" && tokens[i + 1]?.kind === "space" && tokens[i + 2]?.text === "10" && tokens[i + 3]?.text === "^";
const closesWithin = (tokens: Token[], open: number, end: number) => {
  const close = matching(tokens, open);
  return close > 0 && close <= end;
};

/** Drops what a formula can't start or end with, and brackets whose partner is outside it. */
function trim(tokens: Token[], start: number, end: number): [number, number] {
  for (;;) {
    const before = `${start},${end}`;
    while (start < end && ["space", "comma", "dots"].includes(tokens[start]!.kind)) start++;
    while (end > start && ["space", "comma"].includes(tokens[end]!.kind)) end--;
    // A formula can open with a sign (−θ, +1) when it is attached, and with nothing else.
    while (start < end && tokens[start]!.kind === "op" && (/^[=<>/^!≤≥≠≈×·∈]$/.test(tokens[start]!.text) || (/^[-+−]$/.test(tokens[start]!.text) && tokens[start + 1]!.kind === "space"))) start++;
    while (end > start && tokens[end]!.kind === "op" && /^[-−=<>/+^≤≥≠≈×·∈]$/.test(tokens[end]!.text)) end--;
    while (end > start && tokens[end]!.kind === "dots") end--;
    // Unmatched brackets at the edges.
    let depth = 0, low = 0;
    for (let i = start; i <= end; i++) {
      if (tokens[i]!.kind === "open") depth++;
      if (tokens[i]!.kind === "close") low = Math.min(low, --depth);
    }
    if (low < 0 && tokens[end]!.kind === "close") end--;
    else if (depth > 0 && tokens[start]!.kind === "open") start++;
    else if (low < 0 || depth > 0) {
      // A stray bracket in the middle: keep the side with the trigger out of it by cutting at the bracket.
      let d = 0;
      for (let i = start; i <= end; i++) {
        if (tokens[i]!.kind === "open") d++;
        if (tokens[i]!.kind === "close" && --d < 0) {
          end = i - 1;
          break;
        }
      }
      if (d > 0) {
        d = 0;
        for (let i = end; i >= start; i--) {
          if (tokens[i]!.kind === "close") d++;
          if (tokens[i]!.kind === "open" && --d < 0) {
            start = i + 1;
            break;
          }
        }
      }
    }
    if (`${start},${end}` === before) return [start, end];
  }
}

/** The LaTeX for a run of tokens. */
function toTex(tokens: Token[]): string {
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const after = tokens[i + 1];
    if (t.kind === "var" && GREEK[t.text] && after?.kind === "num" && /^\d$/.test(after.text)) {
      out += `\\${GREEK[t.text]}_${after.text}`;
      i++;
    } else if (t.kind === "var" && GREEK[t.text]) out += `\\${GREEK[t.text]}${after && /^[A-Za-z]/.test(after.text) ? " " : ""}`;
    else if (t.kind === "var" && t.text.includes("_")) out += t.text;
    else if (t.kind === "func") {
      const based = t.text.match(/^(log|lg)(2|10)$/);
      if (t.text === "sqrt" && after?.kind === "open") {
        const close = matching(tokens, i + 1);
        if (close > 0) {
          out += `\\sqrt{${toTex(tokens.slice(i + 2, close))}}`;
          i = close;
          continue;
        }
      }
      out += based ? `\\${based[1]}_${based[2]!.length > 1 ? `{${based[2]}}` : based[2]}` : `\\${t.text}`;
      if (after && /^[A-Za-z0-9]/.test(after.text)) out += " ";
    } else if (t.kind === "op" && [...t.text].every((c) => c in RAISED)) out += script("^", [...t.text].map((c) => RAISED[c]).join(""));
    else if (t.kind === "op" && [...t.text].every((c) => c in LOWERED)) out += script("_", [...t.text].map((c) => LOWERED[c]).join(""));
    else if (t.text === "^" && after?.kind === "num" && after.text.length > 1) {
      out += `^{${after.text}}`;
      i++;
    } else if (t.text === "^" && after?.kind === "open") {
      const close = matching(tokens, i + 1);
      if (close > 0) {
        out += `^{${toTex(tokens.slice(i + 2, close))}}`;
        i = close;
      } else out += t.text;
    } else if (isTimes(tokens, i)) out += "\\times";
    else if (t.kind === "sym" && t.text === "√" && after && isAtom(after)) {
      out += `\\sqrt{${toTex([after])}}`;
      i++;
    } else if (SYMBOL[t.text] !== undefined) out += tokens[i + 1]?.kind === "space" || !after ? SYMBOL[t.text]!.trimEnd() : SYMBOL[t.text];
    else if (t.kind === "dots") out += after && after.kind !== "space" && after.kind !== "comma" ? "\\dots " : "\\dots";
    else if (t.text === "*") out += "\\cdot ";
    else out += t.text;
  }
  return out;
}
const script = (mark: string, value: string) => `${mark}${value.length === 1 ? value : `{${value}}`}`;

// Formulas, `code`, links, and Windows paths (C:\temp\new, \\server\share).
const PROTECTED = /\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|```[\s\S]*?```|`[^`\n]+`|https?:\/\/\S+|\b[A-Za-z]:\\\S*|(?<![^\s"'(])\\\\[A-Za-z][\w.-]+\\[\w$.\\-]+/g;

/** Code, links and paths: never math, whatever is in them. Backslashes that JSON doubled ("\\\\alpha\\\\beta") are not a path. */
const LITERAL = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/\S+|\b[A-Za-z]:\\(?!\\)\S*|(?<![^\s"'(])\\\\[A-Za-z][\w.-]+\\(?!\\)[\w$.\\-]+/g;

/** Rewrites the plain text between formulas, code and links, or between whatever `keep` finds. */
function eachPlain(text: string, rewrite: (plain: string) => string, keep = PROTECTED) {
  let out = "", last = 0;
  for (const m of text.matchAll(keep)) {
    out += rewrite(text.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + rewrite(text.slice(last));
}

function convertPlain(plain: string, variables: ReadonlySet<string> | null): string {
  const tokens = tokenize(plain);
  markTriggers(tokens, variables);
  // A text about the characters themselves ("NFKC folds ₂ and ² into 2") must keep them as they are.
  const aboutCharacters = /\b(?:Unicode|NFKC|NFKD|NFC|superscripts?|subscripts?|code ?points?)\b/i.test(plain);
  let out = "", done = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i]!.trigger || i < done) continue;
    const [start, end] = grow(tokens, i);
    if (start < done || end < i || start > i) continue;
    const run = tokens.slice(start, end + 1);
    // A lone number or an unconverted word is not a formula.
    if (!run.some((t) => t.trigger)) continue;
    if (isPartial(tokens, start, end) || isUnit(tokens, start, end) || isLiteral(tokens, start, end, aboutCharacters)) {
      i = end;
      continue;
    }
    out += tokens.slice(done, start).map((t) => t.text).join("") + `\\(${toTex(run)}\\)`;
    done = end + 1;
  }
  return out + tokens.slice(done).map((t) => t.text).join("");
}

/** Whether a run is only part of an expression: it touches a word, or an operator leads out of it ("W0 + (α/r)BA"). */
function isPartial(tokens: Token[], start: number, end: number) {
  const glued = (t: Token | undefined) => !!t && (t.kind === "word" || t.kind === "var" || t.kind === "num" || t.kind === "coef" || t.kind === "bar" || t.text === "[" || t.text === "]" || t.text === "_" || t.text === "$");
  if (glued(tokens[start - 1]) || glued(tokens[end + 1])) return true;
  const beyond = (i: number, step: number) => (tokens[i]?.kind === "space" ? tokens[i + step] : tokens[i]);
  const leads = (t: Token | undefined) => !!t && ((t.kind === "op" && /^[-+−/=<>^≤≥≠≈×·]$/.test(t.text)) || (t.kind === "other" && /^(?:\*\*?|<=|>=|==|!=|%|\$)$/.test(t.text)));
  return leads(beyond(start - 1, -1)) || leads(beyond(end + 1, 1));
}
/** Raised and lowered characters that are not math here: a chemical formula (H₂O), or a text about the characters. */
function isLiteral(tokens: Token[], start: number, end: number, aboutCharacters: boolean) {
  const run = tokens.slice(start, end + 1);
  const scripts = run.filter((t) => t.kind === "op" && [...t.text].every((c) => c in RAISED || c in LOWERED));
  if (!scripts.length) return false;
  if (aboutCharacters && !run.some((t) => t.text === "^" || t.kind === "tex")) return true;
  return run.some((t, i) => t.kind === "op" && [...t.text].every((c) => c in LOWERED) && /^[A-Z]/.test(run[i + 1]?.text ?? "") && /^[A-Z]/.test(run[i - 1]?.text ?? ""));
}

/** Units after a number, such as "9.8 m/s²" or "5 m²", are not formulas. */
function isUnit(tokens: Token[], start: number, end: number) {
  const before = tokens[start - 1]?.kind === "space" ? tokens[start - 2] : tokens[start - 1];
  if (before?.kind !== "num") return false;
  return tokens.slice(start, end + 1).every((t) => (t.kind === "var" && /^[A-Za-zΩμ]$/.test(t.text)) || t.text === "/" || t.text === "·" || (t.kind === "op" && [...t.text].every((c) => c in RAISED)));
}

/** $x^2$ and $$…$$ become \( \) and \[ \]. "$5" and "$3 per million and $15" stay. */
function dollars(text: string) {
  return text
    .replace(/\$\$([^$]+?)\$\$/g, (m, tex: string) => (/[\\^_=]/.test(tex) ? `\\[${tex.trim()}\\]` : m))
    .replace(/(?<![\w$\\])\$(?!\s)([^$\n]{1,200}?)(?<!\s)\$(?![\w$])/g, (m, tex: string) => (/[\\^_]/.test(tex) || /^[A-Za-z](?:\s*[=+\-<>]\s*\S+)?$/.test(tex) ? `\\(${tex}\\)` : m));
}

const VARIABLE = /(?<![A-Za-z\\])[b-z](?![A-Za-z])/g;
/** The single-letter variables used in a text's formulas. */
export function variablesIn(text: string, into = new Set<string>()) {
  for (const m of text.matchAll(/\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g)) {
    const tex = (m[1] ?? m[2]!).replace(/\\(?:text|mathrm|operatorname|textbf|mathbf)\{[^{}]*\}/g, " ").replace(/\\[A-Za-z]+/g, " ");
    for (const v of tex.match(VARIABLE) ?? []) into.add(v);
  }
  return into;
}

/** A variable from the formulas standing alone in a sentence ("an array of size n") becomes a formula too. */
function promote(plain: string, variables: ReadonlySet<string>) {
  if (!variables.size) return plain;
  return plain.replace(/(^|\s)([b-z])(?=[\s,.;:?!)]|$)/g, (m, lead: string, letter: string, offset: number) => {
    if (!variables.has(letter)) return m;
    const rest = plain.slice(offset + m.length);
    const head = plain.slice(0, offset + lead.length);
    // "e.g." and "i.e.", a letter next to an operator ("i*i <= n"), or one between numbers ("3 x 4").
    if (/^\.[A-Za-z]/.test(rest) || /[A-Za-z]\.$/.test(head)) return m;
    if (!/^(?:[,.;:?!)]|\s+[\p{L}("'\\]|\s*$)/u.test(rest) || !/(?:^|[\p{L},.;:)"'])\s*$/u.test(head)) return m;
    // A unit after a number ("0.5 g", "3 x 4").
    if (/\d\s*$/.test(head)) return m;
    return `${lead}\\(${letter}\\)`;
  });
}

function pass(text: string, variables: ReadonlySet<string> | null) {
  return eachPlain(text, (plain) => {
    const converted = convertPlain(plain, variables);
    return variables ? eachPlain(converted, (rest) => promote(rest, variables)) : converted;
  });
}

/** One text, on its own. Prefer normalizeQuestion, which lets a question's fields share their variables. */
export function normalizeMath(text: string): string {
  return normalizeTexts([text])[0]!;
}

const LONGEST = 8000;
/** Texts that belong together: a question's prompt, options and reference. Each comes back rewritten, or as it was. */
export function normalizeTexts(texts: string[], debug = false): string[] {
  // Far longer than any question. Reading it could take too long for one request.
  if (texts.some((text) => text.length > LONGEST)) return texts;
  const sources = texts.map((text) => eachPlain(text, repairEscapes, LITERAL));
  // Where ^ is an operator of a language, 2^3 is 1 and not 8, in a prompt that asks about it and in its options.
  const xor = XOR.test(sources[0] ?? "") && sources[0]!.replace(COST, "").includes("^");
  const code = sources.map((text) => isCode(text) || (xor && !/\\[A-Za-z(\[]/.test(text)));
  let current = sources.map((text, i) => {
    if (code[i]) return text;
    const first = eachPlain(text, dollars, LITERAL);
    if (isBareFormula(first)) return `\\(${first.trim()}\\)`;
    return pass(eachPlain(first, (plain) => wrapFormulas(plain.replace(/(\d)\\%/g, "$1%"))), null);
  });
  // Variables found in one field make formulas of the same letters in another, so repeat until nothing changes.
  for (let round = 0; round < 4; round++) {
    const variables = new Set<string>();
    for (const text of current) variablesIn(text, variables);
    const next = current.map((text, i) => code[i] ? text : (variables.size && isExpression(text) ? expression(text) : pass(text, variables)));
    if (next.every((text, i) => text === current[i])) break;
    current = next;
  }
  if (debug) return current;
  return current.map((text, i) => finish(sameContent(sources[i]!, text) && !cutsANumber(sources[i]!, text) ? text : sources[i]!));
}

const AXIS = String.raw`[-+=<>]|\\(?:cdot|times|oplus|otimes|cup|cap|le|ge|leq|geq|to)(?![A-Za-z])`;
const DOTS = new RegExp(String.raw`(?<before>(?:${AXIS})\s*)?\\dots(?![A-Za-z])(?=(?<after>\s*(?:${AXIS}))?)`, "g");
/** \sqrt takes one character unless it has braces: \sqrt12 is the root of 1, then a 2. */
const roots = (tex: string) => {
  let out = "", last = 0;
  for (const m of tex.matchAll(/\\sqrt\s*(?:([-−]?(?:\d+(?:\.\d+)?|[A-Za-z](?![A-Za-z])))|\()/g)) {
    if (m.index < last) continue;
    let end = m.index + m[0].length;
    let body = m[1];
    if (body === undefined) {
      const close = groupEnd(tex, end - 1, "(", ")");
      if (close < 0) continue;
      body = roots(tex.slice(end, close - 1));
      end = close;
    }
    out += `${tex.slice(last, m.index)}\\sqrt{${body}}`;
    last = end;
  }
  return out + tex.slice(last);
};
/**
 * \dots and \operatorname as commands every client can set. The iPhone app's typesetter knows neither, and the versions
 * already installed would show their names. Dots sit on the axis next to an operator and on the baseline in a list.
 */
const plainCommands = (tex: string) =>
  tex
    .replace(DOTS, (...m) => { const { before, after } = m.at(-1) as Record<string, string | undefined>; return `${before ?? ""}${before || after ? "\\cdots" : "\\ldots"}`; })
    .replace(/\\operatorname\{([A-Za-z]+)\}(\s*(?=[A-Za-z0-9\\]))?/g, (m, name: string, gap?: string) => `\\mathrm{${name}}${gap === undefined ? "" : "\\,"}`);

/** Lines of a program or a query typed without backticks: "int x = a^b;", "return x_i;", "SELECT a_b FROM t". */
const CODE = /(?<!\\)\b(?:int|float|double|char|bool|const|unsigned|long)\s+\*?[A-Za-z_]\w*\s*(?:=|;|\[|\()[^;]*;|\breturn\s+(?=[\w ]*[_([\d+*/])[\w.()[\]+*/ -]{1,40};|;\s*(?:$|\n|\})|\bSELECT\s[\s\S]+?\sFROM\s|\bdef \w+\(|\b(?:for|while|if)\s*\([^)]*\)\s*(?:\{|return\b)/;
/** Names that are only ever languages count anywhere in a prompt; C, Go and the like, which are also variables or words, only as "in C", "using Go" or "C:". */
const XOR = /\b(?:XOR|xor|[Bb]itwise|caret)\b|\b(?:Python ?\d?|Java|JavaScript|TypeScript|PHP|Kotlin|Golang)\b|\bC(?:\+\+|#)|\b(?:[Ii]n|[Uu]sing|[Ww]ith) (?:C|Go|Rust|Ruby|Swift)(?![\w'])(?!\s*[=^+*/<>-])|^\s*(?:C|Go|Rust|Ruby|Swift)(?:\s*:|\s+(?:code|program|expression)\b)/;
/** A cost, O(n^2), is math in any language. */
const COST = /(?<![A-Za-z])[OΘΩ]\((?:[^()]|\([^()]*\))*\)/g;
const isCode = (text: string) => { let plain = ""; eachPlain(text, (part) => { plain += part; return part; }); return CODE.test(plain); };

/** A power or an index of more than one character. A command only when it is a letter: \frac and the like have arguments. */
const EXPONENT = new RegExp(String.raw`([\^_])([-−+]?\d+\.\d+|[-−+]?\d{2,}|[-−+]\d|[-−](?:[A-Za-z]|\\(?:${[...new Set(Object.values(GREEK)), "infty"].join("|")})(?![A-Za-z])))`, "g");
/**
 * The last touches inside formulas, whoever wrote their delimiters. 2^31 and x^-1 raise only one character in LaTeX,
 * so what was meant gets braces. The clients read an inline formula on one line, so line breaks become spaces, and a
 * LaTeX comment, which would then hide the rest, goes.
 */
const finish = (text: string) =>
  text.replace(/```[\s\S]*?```|`[^`\n]+`|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/g, (m) => {
    if (m[0] === "`" || m.includes("\\verb")) return m;
    const tex = (m.slice(0, 2) + roots(plainCommands(spellSymbols(m.slice(2, -2)))) + m.slice(-2)).replace(EXPONENT, "$1{$2}");
    return m[1] === "(" ? tex.replace(/(?<!\\)%[^\n]*\n/g, "\n").replace(/\s*\n\s*/g, " ") : tex;
  });
/** Whether a rewrite ended or began a formula in the middle of a number, which would change its value. */
const cutsANumber = (before: string, after: string) => {
  const cuts = (text: string) => text.match(/\\\)[.,]?\d|\d[.,]?\\\(/g)?.length ?? 0;
  return cuts(after) > cuts(before);
};

/** What a learner reads of one question. `feedback` is the verdict's text. The answer they gave is theirs, and never here. */
type Shown = { prompt: string; options: string[] | null; reference: string | null; why: string | null; feedback: string | null };
const shown = new Map<string, Shown>();
/**
 * A stored question as it is sent to a client: every formula in one form, whatever was stored. This runs on the way
 * out, so questions written before the rules existed look right with no change to the data.
 */
export function showQuestion(q: Partial<Shown> & { prompt: string }): Shown {
  const source: Shown = { prompt: q.prompt, options: q.options ?? null, reference: q.reference ?? null, why: q.why ?? null, feedback: q.feedback ?? null };
  const key = JSON.stringify(source);
  let view = shown.get(key);
  if (!view) {
    // The prompt and options are read on their own, so they look the same when the question is asked, when it is
    // recalled and with its verdict, whatever else comes along each time.
    view = { ...normalizeQuestion(source), ...normalizeQuestion({ prompt: source.prompt, options: source.options }) };
    if (shown.size >= 500) shown.delete(shown.keys().next().value!);
    shown.set(key, view);
  }
  return view;
}

type Texts = { feedback?: string | null; prompt: string; options?: string[] | null; reference?: string | null; why?: string | null };
/** A question with its math normalised. Options keep their order, so the answer key is untouched. */
export function normalizeQuestion<Q extends Texts>(q: Q): Q {
  const options = q.options ?? [];
  const fields = [q.prompt, ...options, q.reference ?? "", q.why ?? "", q.feedback ?? ""];
  const out = normalizeTexts(fields);
  const fixedOptions = out.slice(1, 1 + options.length);
  // Options must stay distinct, or two of them could read the same.
  const keepOptions = new Set(fixedOptions).size === new Set(options).size;
  return {
    ...q,
    prompt: out[0]!,
    ...(q.options ? { options: keepOptions ? fixedOptions : options } : {}),
    ...(q.reference != null ? { reference: out[1 + options.length]! } : {}),
    ...(q.why != null ? { why: out[2 + options.length]! } : {}),
    ...(q.feedback != null ? { feedback: out[3 + options.length]! } : {}),
  };
}

/** Commands that spell a letter or a function name. Every other command is a symbol or a style, with no letters of its own. */
const SPELLED: Record<string, string> = {
  ...Object.fromEntries(Object.entries(GREEK).map(([letter, name]) => [name, letter])),
  ...Object.fromEntries("log lg ln sqrt min max exp sin cos tan sinh cosh tanh det dim sup inf lim Pr".split(" ").map((name) => [name, name])),
};
const DOUBLED: Record<string, string> = { ℝ: "R", ℕ: "N", ℤ: "Z", ℚ: "Q", ℂ: "C", "𝔼": "E", ϕ: "φ", ϵ: "ε" };
/** The letters and digits of a text, with typeset and plain spellings of the same thing made equal. */
export function contentOf(text: string) {
  return text
    .replace(/(\d) x (?=10\^)/g, "$1 ")
    .replace(/[ℝℕℤℚℂ𝔼ϕϵ]/gu, (c) => DOUBLED[c]!)
    .replace(/√/g, "sqrt")
    .replace(/\\([A-Za-z]+)/g, (m, name: string) => (name === "Sigma" ? "" : SPELLED[name]) ?? (COMMANDS.has(name) ? "" : m))
    .replace(/[ℓΣ]/g, "") // Σ is typed both for the letter and for a sum
    .replace(new RegExp(`[${UP}${DOWN}]`, "gu"), (c) => RAISED[c] ?? LOWERED[c] ?? c)
    .replace(/[^\p{L}\p{N}]/gu, "");
}
/** Whether a rewrite kept every letter and digit, in order. */
export function sameContent(before: string, after: string) {
  return contentOf(before) === contentOf(after);
}

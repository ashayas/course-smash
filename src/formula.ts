// Finds whole formulas in text where a model wrote LaTeX, or math in Unicode, without delimiters:
// "The norm \|v\| = \sqrt{v_1^2 + v_2^2} is never negative" and "θ_{t+1} = θ_t − η∇L(θ_t)".
//
// It reads the text as pieces (a command with its arguments, an environment, a script, a letter, an operator),
// splits it at prose, and puts \( \) around each stretch that holds something only a formula has. A piece is never
// cut in half, so \frac{…}{…} and \begin{pmatrix}…\end{pmatrix} always stay in one formula.
// Shorter plain-text math, such as O(n^2), is left for the rules in math.ts, which run afterwards.

export const GREEK: Record<string, string> = {
  α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "epsilon", ζ: "zeta", η: "eta", θ: "theta", ι: "iota", κ: "kappa", λ: "lambda", μ: "mu", ν: "nu", ξ: "xi",
  π: "pi", ρ: "rho", σ: "sigma", τ: "tau", υ: "upsilon", φ: "phi", χ: "chi", ψ: "psi", ω: "omega", ϕ: "phi", ϵ: "epsilon",
  Γ: "Gamma", Δ: "Delta", Θ: "Theta", Λ: "Lambda", Ξ: "Xi", Π: "Pi", Σ: "Sigma", Φ: "Phi", Ψ: "Psi", Ω: "Omega",
};
export const RAISED: Record<string, string> = { "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "ⁿ": "n", "ⁱ": "i", "⁺": "+", "⁻": "-", "ᵏ": "k", "ᵐ": "m", "ᵀ": "T", "ʲ": "j", "ˣ": "x", "ᵗ": "t", "ᵈ": "d", "⁽": "(", "⁾": ")" };
export const LOWERED: Record<string, string> = { "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9", "ₙ": "n", "ᵢ": "i", "ⱼ": "j", "ₖ": "k", "ₘ": "m", "ₜ": "t", "ₓ": "x", "₊": "+", "₋": "-", "₍": "(", "₎": ")" };

/** Characters that are operators or symbols, and their command. `strong` ones only appear in math. */
const SYMBOLS: Record<string, { tex: string; op: boolean; strong: boolean }> = {};
for (const [chars, op, strong] of [
  ["≤le ≥ge ≠ne ≈approx ×times ·cdot →to ±pm", true, false],
  ["∈in ∉notin ⊂subset ⊆subseteq ⊇supseteq ∪cup ∩cap ∝propto ≡equiv ≪ll ≫gg ⋅cdot ∘circ ⊙odot ⊗otimes ⊕oplus ↦mapsto ⟂perp", true, true],
  ["∞infty", false, false],
  ["∇nabla ∂partial ∑sum ∏prod ∫int ∀forall ∃exists ∅emptyset ℓell", false, true],
] as const) {
  for (const entry of chars.split(" ")) SYMBOLS[entry[0]!] = { tex: `\\${entry.slice(1)}`, op, strong };
}
const BLACKBOARD: Record<string, string> = { ℝ: "R", ℕ: "N", ℤ: "Z", ℚ: "Q", ℂ: "C", "𝔼": "E" };

/** Commands that are a relation or an operator, so what follows them is not a new sentence. */
const OPERATORS = new Set(
  "cdot times div pm mp le ge leq geq ll gg ne neq approx sim simeq cong equiv propto to rightarrow leftarrow Rightarrow Leftarrow leftrightarrow Leftrightarrow implies iff mapsto gets longrightarrow in notin ni subset subseteq supset supseteq cup cap setminus land lor wedge vee oplus otimes odot circ mid parallel perp ast star bmod coloneqq triangleq mod".split(" "),
);
/** Backslash words that are LaTeX. "C:\Users", "\n" and "\u0436" are not. */
export const COMMANDS = new Set([
  ...OPERATORS, ...Object.values(GREEK),
  ...("frac tfrac dfrac cfrac sqrt sum prod int iint oint log ln lg exp sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan det dim ker gcd lim limsup liminf sup inf min max arg argmin argmax Pr deg hom " +
    "mathbb mathbf mathrm mathcal mathsf mathtt mathit mathfrak mathscr boldsymbol bm text textbf textit textrm operatorname " +
    "begin end left right big Big bigg Bigg bigl bigr Bigl Bigr middle dots ldots cdots vdots ddots infty forall exists nexists neg lnot emptyset varnothing partial nabla " +
    "bar hat vec top bot ell hbar lceil rceil lfloor rfloor langle rangle lVert rVert lvert rvert Vert vert binom tbinom dbinom quad qquad angle degree prime " +
    "overline underline widehat widetilde tilde dot ddot overset underset stackrel underbrace overbrace boxed pmod displaystyle textstyle limits varepsilon vartheta varphi varrho varsigma therefore because square Box blacksquare Re Im aleph").split(" "),
]);
const SIZES = /^(?:left|right|middle|[bB]igg?[lr]?)$/;
const FUNCTIONS = new Set("log ln lg exp sin cos tan tanh sinh cosh det".split(" "));
/** Names that are functions only when a bracket or a script follows directly. */
const NAMED = new Set("min max argmin argmax softmax sigmoid relu ReLU tr rank dim sup inf lim Pr Var Cov sign diag sqrt KL MSE Attention mod".split(" "));
const BUILT_IN = new Set("log ln lg exp sin cos tan tanh sinh cosh det min max argmin argmax dim sup inf lim Pr".split(" ").filter((f) => !f.startsWith("arg")));
/** Two letters that are a word, a unit or a name, not a product such as "bc". */
const WORDS = new Set(
  "ad ah ai am an as at be by do eg ex go he hi id ie if in is it me my no of oh ok on or os so to up us vs we ml ms ns us kg km cm mm nm gb mb kb tb hz mw kw db ip vm io ui pc tv qa pr ci cd ca".split(" ").filter((w) => w !== "ad"),
);

type Kind = "tex" | "var" | "num" | "op" | "open" | "close" | "bar" | "comma" | "dots" | "space" | "func" | "pair" | "script" | "stop";
type Piece = { kind: Kind; text: string; tex: string; strong?: boolean; plain?: boolean };

/** The index just past the bracket group that starts at `at`, or -1 when it never closes. */
export function groupEnd(text: string, at: number, open = "{", close = "}") {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === "\\" && open === "{") { i++; continue; }
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i + 1;
  }
  return -1;
}

/** A command with every argument that follows it, read from the backslash at `at`. Null when it isn't LaTeX. */
function command(text: string, at: number): Piece | null {
  const name = /^\\([A-Za-z]+)/.exec(text.slice(at, at + 40))?.[1];
  if (!name || !COMMANDS.has(name) || text.startsWith("{}", at + 1 + name.length)) return null; // \boxed{} names the command
  let end = at + 1 + name.length;
  if (name === "begin") {
    const env = /^\{([a-z]+\*?)\}/.exec(text.slice(end, end + 24))?.[1];
    if (!env) return null;
    const closing = `\\end{${env}}`;
    const stop = text.indexOf(closing, end);
    if (stop < 0) return null;
    return take("tex", stop + closing.length, true);
  }
  if (name === "end") return null;
  if (SIZES.test(name)) {
    const delimiter = /^\s*(?:\\[A-Za-z]+|\\[{}|]|[()[\]|./<>])/.exec(text.slice(end, end + 12))?.[0];
    if (!delimiter) return null;
    end += delimiter.length;
    const opens = name === "left" || /l$/.test(name) || (!/r(?:ight)?$/.test(name) && /[([{]$/.test(delimiter));
    const closes = name === "right" || /r$/.test(name) || (!/l(?:eft)?$/.test(name) && /[)\]}]$/.test(delimiter));
    return take(opens ? "open" : closes ? "close" : "bar", end, true);
  }
  if (name === "sqrt" && text[end] === "[") {
    const past = groupEnd(text, end, "[", "]");
    if (past > 0) end = past;
  }
  while (text[end] === "{") {
    const past = groupEnd(text, end);
    if (past < 0) return null;
    end = past;
  }
  if (/^[lr](?:angle|ceil|floor|Vert|vert)$/.test(name)) return take(name[0] === "l" ? "open" : "close", end, true);
  if (/^l?dots$|^cdots$/.test(name)) return take("dots", end, true);
  return take(OPERATORS.has(name) ? "op" : "tex", end, true);

  function take(kind: Kind, to: number, strong: boolean): Piece {
    const source = text.slice(at, to);
    return { kind, text: source, tex: source, strong };
  }
}

/** What follows ^ or _, from the character after it. Returns the end of it, or -1 when this isn't a script. */
function scriptEnd(text: string, at: number, raised: boolean) {
  const rest = text.slice(at, at + 60);
  if (rest[0] === "{") return groupEnd(text, at);
  if (rest[0] === "\\") {
    const inner = command(text, at);
    return inner ? at + inner.text.length : -1;
  }
  if (raised && rest[0] === "(") return groupEnd(text, at, "(", ")");
  const plain = (raised ? /^(?:[-−+]?\d+(?:\.\d+)?(?![\w.]*[A-Za-z_])(?!\.?\d)|[A-Za-zα-ωϕϵΑ-Ω*′'∞](?![A-Za-z0-9_]))/u : /^(?:\d+(?![A-Za-z_])|[A-Za-zα-ωϕϵΑ-Ω∞](?![A-Za-z0-9]))/u).exec(rest);
  return plain ? at + plain[0].length : -1;
}

/** x_{j in S}, E_{y ~ pi}: notation typed for a plain-text reader. It reads better as it is than half typeset. */
const SPELLED_OUT = /~| in |(?<![A-Za-z])(?:theta|pi|phi|psi|lambda|gamma|alpha|beta|eta|mu|sigma|tau|epsilon)(?![A-Za-z])/;

/** `aboutCode`: the text is about a pattern language, where \{ \} and \| are escapes. */
function read(text: string, aboutCode: boolean): Piece[] {
  const out: Piece[] = [];
  const last = () => out[out.length - 1];
  const add = (kind: Kind, source: string, tex = source, strong = false) => { out.push({ kind, text: source, tex, strong, plain: source === tex }); };
  const scriptable = () => ["tex", "var", "num", "close", "bar", "script", "func", "pair"].includes(last()?.kind ?? "");
  for (let i = 0; i < text.length;) {
    const c = String.fromCodePoint(text.codePointAt(i)!);
    const rest = text.slice(i, i + 80);
    let m: RegExpExecArray | null;
    if ((m = /^\s+/.exec(rest))) add("space", m[0]);
    else if (c === "\\") {
      const piece = command(text, i);
      if (piece) out.push(piece);
      else if ((m = /^\\([{}|])/.exec(rest)) && !aboutCode) add(m[1] === "{" ? "open" : m[1] === "}" ? "close" : "bar", m[0], m[0], true);
      else if ((m = /^\\[,;:! ]/.exec(rest)) && out.length && last()!.kind !== "stop") add("space", m[0]);
      else if ((m = /^\\[%&#_$]/.exec(rest))) add("stop", m[0]);
      else add("stop", /^\\[A-Za-z0-9]*/.exec(rest)![0]);
    } else if (c === "^" || c === "_") {
      let end = scriptable() ? scriptEnd(text, i + 1, c === "^") : -1;
      if (end > 0 && !text.includes("\\") && SPELLED_OUT.test(text.slice(i + 1, end))) end = -1;
      if (end < 0) add("stop", /^[_^]+[A-Za-z0-9_]*/.exec(rest)![0]);
      else {
        const body = text.slice(i + 1, end);
        const inner = body[0] === "{" || body[0] === "(" ? body.slice(1, -1) : body;
        const tex = convert(inner);
        out.push({ kind: "script", text: c + body, tex: `${c}${body[0] === "\\" ? tex : tex.length === 1 && body[0] !== "{" ? tex : `{${tex}}`}`, strong: body[0] === "{" || body[0] === "\\" || /^[-−]/.test(body) || body === "T" });
      }
    } else if (c in RAISED || c in LOWERED) {
      const table = c in RAISED ? RAISED : LOWERED;
      let end = i;
      while (end < text.length && text[end]! in table) end++;
      const body = [...text.slice(i, end)].map((x) => table[x]).join("");
      if (scriptable()) add("script", text.slice(i, end), `${table === RAISED ? "^" : "_"}${body.length === 1 ? body : `{${body}}`}`);
      else add("stop", text.slice(i, end));
    } else if ((m = /^[A-Za-z]+/.exec(rest))) {
      const word = m[0], next = text[i + word.length] ?? "";
      const prime = /^['′](?![A-Za-z])/.test(text.slice(i + word.length));
      const glued = /[=+\-−/^_([|)\]·×{]/.test(next) || next in RAISED || next in LOWERED;
      if (/^\d/.test(next)) {
        add("stop", /^[A-Za-z0-9_]+/.exec(rest)![0]); // t1 and W0 are names
        i += last()!.text.length;
        continue;
      }
      if (word === "x" && last()?.kind === "space" && out[out.length - 2]?.kind === "num" && /^x\s+10\^/.test(rest)) add("op", word, "\\times");
      else if (word.length === 1) add("var", word + (prime ? "'" : ""), word + (prime ? "'" : ""));
      else if (FUNCTIONS.has(word) && (glued || /^\s+[A-Za-z0-9\\(α-ωΑ-Ω|](?![A-Za-z])/u.test(text.slice(i + word.length)))) add("func", word, `\\${word}`);
      else if (NAMED.has(word) && /[([{_^\\]/.test(next)) add("func", word, BUILT_IN.has(word) ? `\\${word}` : word === "sqrt" ? "\\sqrt" : `\\operatorname{${word}}`);
      else if (word.length === 2 && !WORDS.has(word.toLowerCase()) && (/^(?:[a-z]{2}|[A-Z]{2})$/.test(word))) add("pair", word);
      else add("stop", word);
      if (prime && word.length === 1) i++;
      i += word.length;
      continue;
    } else if ((m = /^\d+[A-Za-z]\d\w*/.exec(rest))) add("stop", m[0]); // 32x32
    else if ((m = /^\d+(?:[.,]\d+)*/.exec(rest))) add("num", m[0]);
    else if (c === "Σ" && /^Σ(?:\s*[_ᵢⱼₖ₍]|\s+[A-Za-z(](?![A-Za-z]))/.test(rest) && !/[A-Za-z0-9)]/.test(text[i - 1] ?? "")) add("tex", c, "\\sum"); // a sum typed as a sigma
    else if (c in GREEK && (m = /^.(\d)(?![\d.])/u.exec(rest))) add("var", m[0], `\\${GREEK[c]}_${m[1]}`); // θ1
    else if (c in GREEK) add("var", c, `\\${GREEK[c]}`);
    else if (c in BLACKBOARD) add("var", c, `\\mathbb{${BLACKBOARD[c]}}`, true);
    else if (c === "√") add("tex", c, "\\sqrt", true);
    else if (c === "‖" || (rest.startsWith("||") && !/^\|\|\s/.test(rest) || (rest.startsWith("||") && last()?.kind !== "space"))) add("bar", c === "‖" ? c : "||", "\\|", c === "‖");
    else if (c in SYMBOLS) add(SYMBOLS[c]!.op ? "op" : "tex", c, SYMBOLS[c]!.tex, SYMBOLS[c]!.strong);
    else if ((m = /^(?:\*\*|==|!=|<=|>=|&&|->|=>|\+\+|--|\+=|-=)/.exec(rest))) add("stop", m[0]);
    else if (c === "−") add("op", c, "-");
    else if (c === "~") add("op", c, "\\sim ");
    else if (c === "*" && ["var", "close"].includes(last()?.kind ?? "") && /^\*\s*(?:$|[=<>⊗⊙·×,)])/.test(rest)) add("script", c, "^*");
    else if (c === "*") add("op", c, "\\cdot");
    else if ((m = /^(?::=|[-+=<>/])/.exec(rest))) add("op", m[0]);
    else if (c === "!" && ["var", "num", "close"].includes(last()?.kind ?? "")) add("script", c);
    else if ((m = /^(?:…|⋯|\.\.\.)/.exec(rest))) add("dots", m[0], "\\dots");
    else if (c === "(" || c === "[") add("open", c);
    else if (c === ")" || c === "]") add("close", c);
    else if (c === "|") add("bar", c);
    else if (c === ",") add("comma", c);
    else add("stop", c);
    i += last()!.text.length;
  }
  return out;
}

const ATOMS = new Set<Kind>(["tex", "var", "num", "close", "script", "pair", "bar", "dots"]);

/** The LaTeX for the pieces. √ and sqrt take what follows them as their argument. */
function write(pieces: Piece[]) {
  let out = "";
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!;
    if (p.tex === "\\sqrt") {
      const next = pieces[i + 1];
      if (next?.kind === "op" && next.tex === "-" && ["var", "num"].includes(pieces[i + 2]?.kind ?? "")) {
        out += `\\sqrt{-${pieces[i + 2]!.tex}}`;
        i += 2;
        continue;
      }
      if (next?.kind === "open" && next.text === "(") {
        const close = partner(pieces, i + 1);
        if (close > 0) {
          out += `\\sqrt{${write(pieces.slice(i + 2, close))}}`;
          i = close;
          continue;
        }
      } else if (next && ["var", "num"].includes(next.kind)) {
        const scripted = pieces[i + 2]?.kind === "script" && !/^\^|^!/.test(pieces[i + 2]!.tex);
        out += `\\sqrt{${write(pieces.slice(i + 1, i + (scripted ? 3 : 2)))}}`;
        i += scripted ? 2 : 1;
        continue;
      }
    }
    out += p.tex;
    const next = pieces[i + 1];
    // \pi followed by a letter would read as another command.
    if (next && /\\[A-Za-z]+$/.test(p.tex) && /^[A-Za-z]/.test(next.tex)) out += " ";
  }
  return out;
}
/** Symbols and Greek letters typed inside a formula, as commands. Not every client's typesetter knows the characters. */
export const spellSymbols = (tex: string) =>
  /^[\x00-\x7f]*$/.test(tex) ? tex : tex.replace(/\\(?:text[a-z]*|mbox)\{[^{}]*\}|[⁰¹²³⁴-⁹ⁿⁱ⁺⁻ᵏᵐᵀʲˣᵗᵈ⁽⁾]+|[₀-₉ₙᵢⱼₖₘₜₓ₊₋₍₎]+|[^\x00-\x7f]/gu, (c, at: number) => {
    if (c[0] === "\\") return c;
    const table = c[0]! in RAISED ? RAISED : c[0]! in LOWERED ? LOWERED : null;
    if (table) return `${table === RAISED ? "^" : "_"}{${[...c].map((x) => table[x]).join("")}}`;
    const command = c in GREEK ? `\\${GREEK[c]}` : c in BLACKBOARD ? `\\mathbb{${BLACKBOARD[c]}}` : c in SYMBOLS ? SYMBOLS[c]!.tex : c === "−" ? "-" : c === "…" ? "\\ldots" : c === "⋯" ? "\\cdots" : c === "‖" ? "\\|" : c === "√" ? "\\sqrt" : null;
    return command ? command + (/[A-Za-z]$/.test(command) && /[A-Za-z]/.test(tex[at + c.length] ?? "") ? " " : "") : c;
  });
/** Unicode inside a script or an argument, as LaTeX. */
const convert = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text : write(read(text, false)));

function partner(pieces: Piece[], open: number) {
  let depth = 0;
  for (let i = open; i < pieces.length; i++) {
    if (pieces[i]!.kind === "open") depth++;
    else if (pieces[i]!.kind === "close" && --depth === 0) return i;
  }
  return -1;
}

/** Trims a stretch to what a formula can start and end with. Returns null when nothing is left. */
function tidy(all: Piece[], from: number, to: number): [number, number] | null {
  for (;;) {
    const before = `${from},${to}`;
    while (from < to && ["space", "comma"].includes(all[from]!.kind)) from++;
    while (to > from && ["space", "comma"].includes(all[to - 1]!.kind)) to--;
    if (from >= to) return null;
    const first = all[from]!, second = all[from + 1], end = all[to - 1]!;
    // An operator can't open a formula, apart from a sign attached to what follows it.
    if (first.kind === "op" && !(/^[-−+±~]$/.test(first.text) && second && second.kind !== "space") && !(first.strong && to - from === 1)) from++;
    else if (end.kind === "op" && to - from > 1) to--;
    // "a 3 \times 4 matrix", "A \sqrt{n} factor": an article. "a \cdot b" and "A x = b" are not.
    else if (first.kind === "var" && /^[aAI]$/.test(first.text) && second?.kind === "space" && all[from + 2] && all[from + 2]!.kind !== "op" && all[from + 2]!.kind !== "close" && wordAfter(all, to)) from++;
    else {
      // A bracket whose partner is outside: drop it at an edge, and cut at it in the middle.
      const stack: number[] = [];
      let stray = -1;
      for (let i = from; i < to && stray < 0; i++) {
        if (all[i]!.kind === "open") stack.push(i);
        else if (all[i]!.kind === "close" && stack.pop() === undefined) stray = i;
      }
      if (stray < 0 && stack.length) stray = stack[0]!;
      if (stray >= 0) {
        const strongLeft = all.slice(from, stray).some((p) => p.strong);
        if (strongLeft) to = stray;
        else from = stray + 1;
      }
    }
    if (from >= to) return null;
    if (`${from},${to}` === before) return [from, to];
  }
}
const wordAfter = (all: Piece[], to: number) => {
  for (let i = to; i < all.length; i++) if (all[i]!.kind !== "space") return all[i]!.kind === "stop" && /^[A-Za-z]/.test(all[i]!.text);
  return false;
};

/** Whether a stretch is math for certain, or only might be. */
function isFormula(all: Piece[], from: number, to: number) {
  const run = all.slice(from, to);
  if (run.every((p) => p.kind === "space" || p.kind === "comma")) return false;
  const before = all[from - 1], after = all[to];
  // Glued to a word, an underscore or a bracket: part of a name or of code.
  if (after?.kind === "stop" && /^[A-Za-z0-9_^$@#{"`\\]/.test(after.text)) return false;
  const latex = run.some((p) => p.strong && p.text.startsWith("\\"));
  // f_theta(x_t, t) and pi_old(…): the brackets belong to a name that can't be typeset, so neither are they.
  if (before?.kind === "stop" && /[A-Za-z0-9_$@#}`\\]$/.test(before.text) && (run[0]!.kind !== "open" || !latex)) return false;
  if (run[0]!.kind === "script") return false;
  if (run.length === 1 && run[0]!.kind === "op" && !latex) return false; // W1 ∩ W2: the names stay plain, so the sign does too
  // Part of something longer that couldn't be read: leave all of it, unless it is LaTeX, which nobody can read raw.
  const beyond = (i: number, step: number) => (all[i]?.kind === "space" ? all[i + step] : all[i]);
  const cut = (p: Piece | undefined) => !!p && (p.kind === "op" || p.kind === "bar" || p.kind === "open" && all[to] === p || (p.kind === "stop" && /^(?:\*\*|==|!=|<=|>=|[%$&;{}])/.test(p.text)));
  if (!latex && (cut(beyond(from - 1, -1)) || cut(beyond(to, 1)))) return false;
  if (run.some((p) => p.strong)) {
    // One symbol standing alone, such as "→" or "∈" in a sentence about notation, is fine to typeset. A lone bar or bracket is not.
    if (run.filter((p) => p.kind !== "space").every((p) => ["bar", "open", "close"].includes(p.kind))) return false;
    return bars(run);
  }
  // Without anything only LaTeX has: an equation with a raised or lowered variable, such as x² − 5x + 6 = 0.
  if (run.some((p, i) => p.text === "[" && !/^[EP]$/.test(run[i - 1]?.text ?? ""))) return false; // a[i], [B]
  const relation = run.some((p) => p.kind === "op" && /^[=<>≤≥≈]$/.test(p.text));
  // f(x) = 3x + 2, f'(x) = 2x, det(A) = ad − bc, E[X] = …, and an equation with a Greek letter in it.
  const called = run.some((p, i) => {
    if (!["var", "func"].includes(p.kind) || /^(?:min|max)$/.test(p.text) || run[i + 1]?.kind !== "open" || (run[i + 1]!.text === "[" && !/^[EP]$/.test(p.text))) return false;
    const close = partner(run, i + 1);
    return close > i + 2 && run.slice(i + 2, close).some((x) => x.kind === "var") && (run[close + 1]?.kind === "space" ? run[close + 2] : run[close + 1])?.text === "=";
  });
  const greek = run.some((p) => p.kind === "var" && p.text[0]! in GREEK && p.text !== "μ" && p.text !== "Ω");
  const scripts = run.map((p, i) => (p.kind === "script" && p.text !== "!" ? run[i - 1]! : null)).filter((p) => p !== null);
  if (!relation || !(scripts.length || called || greek) || !bars(run)) return false;
  if (!called && !greek && scripts.every((p) => p.kind === "num")) return false;
  // H₂ + O₂, and a quantity with a unit such as 9.8 m/s².
  if ((scripts.length && scripts.every((p) => /^[HONC]$/.test(p.text))) || run.some((p, i) => p.kind === "num" && run[i + 1]?.kind === "space" && ["var", "pair"].includes(run[i + 2]?.kind ?? ""))) return false;
  return true;
}
/** Bars come in pairs, apart from the one in P(A|B) and {x | x > 0}. */
const bars = (run: Piece[]) => run.filter((p) => p.kind === "bar" && p.tex === "\\|").length % 2 === 0;

export const PATTERNS = /\b(?:grep|sed|awk|regex|regexp|regular expression|escape sequence)s?\b/i;

/** Puts \( \) around the formulas in a piece of text that has no delimiters in it. */
export function wrapFormulas(text: string): string {
  if (!/=|[\\^_√∑∏∫∇∂∈∉⊂⊆⊇∪∩∝≡≪≫⋅∘⊙⊗⊕↦∀∃∅ℓℝℕℤℚℂ𝔼‖²³¹⁰-ⁿ₀-₎ᵀᵏᵐᵢⱼₖₘₜₓ]/u.test(text)) return text;
  const pieces = read(text, PATTERNS.test(text));
  // How many brackets are open at each piece, counted from the last piece that ends a formula.
  const depths: number[] = [];
  let open = 0;
  for (const p of pieces) {
    depths.push(open);
    open = p.kind === "stop" ? 0 : open + (p.kind === "open" ? 1 : p.kind === "close" ? -1 : 0);
  }
  let out = "", done = 0;
  const copy = (to: number) => { out += pieces.slice(done, to).map((p) => p.text).join(""); done = to; };
  let from = 0;
  for (let i = 0; i <= pieces.length; i++) {
    if (i < pieces.length && !breaks(pieces, i, depths[i]!)) continue;
    let start = from;
    from = i + 1;
    // A stretch can hold more than one formula once a stray bracket cuts it.
    while (start < i) {
      const span = tidy(pieces, start, i);
      if (!span) break;
      if (isFormula(pieces, ...span)) {
        copy(span[0]);
        out += `\\(${write(pieces.slice(...span)).trim()}\\)`;
        done = span[1];
      }
      start = span[1] + 1;
    }
  }
  copy(pieces.length);
  return out;
}

/** Whether a formula can't run through this piece. `depth` is how many brackets are open there. */
function breaks(all: Piece[], i: number, depth: number) {
  const p = all[i]!;
  if (p.kind === "stop") return true;
  const near = (from: number, step: number) => (all[from]?.kind === "space" ? all[from + step] : all[from]);
  if (p.kind === "comma") {
    // In a list: (1, 2), {1, 2, 3}, or x_1, …, x_n. Not between two parts of a sentence.
    return depth <= 0 && near(i + 1, 1)?.kind !== "dots" && near(i - 1, -1)?.kind !== "dots";
  }
  if (p.kind === "pair") {
    // "bc" in ad − bc, "dx" after an integral. Two letters standing in a sentence are a word.
    const a = near(i - 1, -1), b = near(i + 1, 1);
    const joins = (x: Piece | undefined) => !!x && (x.kind === "op" || x.kind === "script" || x.kind === "open" || x.kind === "close");
    if (all[i - 1]?.kind === "num" || (a?.kind === "num" && all[i - 1]?.kind === "space")) return !joins(b);
    return !(joins(a) || joins(b) || (/^d[a-z]$/.test(p.text) && !!a && a.kind !== "stop"));
  }
  if (p.kind === "var" && /^[aI]$/.test(p.text) && all[i - 1]?.kind === "space" && all[i + 1]?.kind === "space") {
    // The words "a" and "I" in the middle of a sentence.
    const a = near(i - 1, -1), b = near(i + 1, 1);
    return !(a?.kind === "op" || b?.kind === "op");
  }
  return false;
}

/** Whether a short text is nothing but an expression: "y = mx + b" or "n/2". Only safe to ask in a question that has other math in it. */
export function isExpression(text: string) {
  if (text.length > 120 || /\\[([]/.test(text)) return false;
  const pieces = read(text.trim(), false);
  let depth = 0;
  const runs = pieces.every((p, i) => {
    if (breaks(pieces, i, depth)) return false;
    depth += p.kind === "open" ? 1 : p.kind === "close" ? -1 : 0;
    return true;
  });
  return runs && pieces.some((p) => p.kind === "op") && pieces.some((p) => p.kind === "var") && bars(pieces) &&
    !pieces.some((p, i) => ["num", "close"].includes(p.kind) && pieces[i + 1]?.kind === "space" && ["var", "pair"].includes(pieces[i + 2]?.kind ?? "")) && !!tidy(pieces, 0, pieces.length) && String(tidy(pieces, 0, pieces.length)) === `0,${pieces.length}`;
}
export const expression = (text: string) => `\\(${write(read(text.trim(), false)).trim()}\\)`;

/** Whether the whole text is one formula: LaTeX, and no prose outside \text{…}. */
export function isBareFormula(text: string) {
  if (/\\\(|\\\[|\n\s*\n/.test(text) || PATTERNS.test(text)) return false;
  const names = [...text.matchAll(/\\([A-Za-z]+)/g)].map((m) => m[1]!);
  if (names.some((name) => !COMMANDS.has(name))) return false;
  if (!names.length && !/\\\{[\s\S]*\\\}|\\\|[\s\S]*\\\|/.test(text)) return false;
  let depth = 0;
  for (const c of text.replace(/\\[\s\S]/g, "")) if ((depth += c === "{" ? 1 : c === "}" ? -1 : 0) < 0) return false;
  if (depth !== 0) return false;
  const rest = text.replace(/\\(?:text|textbf|textit|textrm|mathrm|mathbf|mathsf|operatorname|begin|end)\*?\{[^{}]*\}/g, " ").replace(/\\[A-Za-z]+/g, " ");
  if (/[`"“”?;]|[A-Za-z]\. |\w\.$/.test(rest)) return false;
  return !(rest.match(/[A-Za-z]{2,}/g) ?? []).some((w) => w.length > 2 ? !FUNCTIONS.has(w) && !NAMED.has(w) : WORDS.has(w.toLowerCase()));
}

/**
 * Undoes what JSON does to LaTeX a model forgot to escape: "\frac" read as a form feed and "rac", "\theta" as a tab
 * and "heta", and the opposite slip, "\\(x\\)" with every backslash doubled.
 */
export function repairEscapes(text: string) {
  if (/[\t\f\b\r\n]/.test(text)) {
    text = text
      .replace(/\f(?=rac|orall)/g, "\\f")
      .replace(/[\b](?=eta|ar\{|egin|inom|oldsymbol|mod)/g, "\\b")
      .replace(/\t(?=heta|imes|ext\{|frac|au(?![a-z])|ilde)/g, "\\t")
      .replace(/\r(?=ho(?![a-z])|ight|angle|floor|ceil|Vert)/g, "\\r")
      .replace(/\n(?=abla|eq(?![a-z])|otin)/g, "\\n");
  }
  // In a text about patterns, two backslashes are the point: "\\\\(a\\\\)" is how Java writes \\(a\\).
  if (text.includes("\\\\") && !text.includes("\\begin") && !PATTERNS.test(text)) {
    text = text.replace(/\\{2,}(?=([A-Za-z]+)|[()[\]{}|])/g, (m, name?: string) => (name === undefined || COMMANDS.has(name) ? "\\" : m));
  }
  return text;
}

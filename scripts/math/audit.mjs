// Counts the kinds of math in a question bank and what is wrong with them. It only reads.
//
//   node scripts/math/audit.mjs data/library.db                 # a SQLite copy of the database
//   node scripts/math/audit.mjs data/library.db --json out.json  # also write every finding, for a gallery
//
// It looks at catalog_questions, questions and recall_questions, whichever exist, and at each text a learner
// sees: the prompt, the options, the reference and the "why" line.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const path = process.argv[2];
if (!path) {
  console.error("usage: node scripts/math/audit.mjs <database.db> [--json out.json]");
  process.exit(1);
}
const jsonOut = process.argv.includes("--json") ? process.argv[process.argv.indexOf("--json") + 1] : null;

// The same KaTeX the web app and the Android app run.
const sandbox = { module: { exports: {} }, exports: {} };
vm.runInNewContext(readFileSync(fileURLToPath(new URL("../../public/vendor/katex.min.js", import.meta.url)), "utf8"), sandbox);
const katex = sandbox.module.exports.default ?? sandbox.module.exports;

const DELIMITED = /\\\((.+?)\\\)|\\\[([\s\S]+?)\\\]/g;
/** The text with its formulas taken out, and the formulas. */
function split(text) {
  const formulas = [];
  const outside = text.replace(DELIMITED, (_, inline, display) => {
    formulas.push({ tex: inline ?? display, display: display != null });
    return " \u0001 ";
  });
  return { outside: outside.replace(/`[^`\n]+`/g, " \u0002 "), formulas };
}

// Each test looks at the text outside \( \) and outside `code`.
const OUTSIDE = {
  "asymptotic in plain text, like O(n^2)": /(?<![A-Za-z])[OΘΩoω]\((?:[^()]|\([^()]*\))*\)/u,
  "power in plain text, like n^2 or 2^n": /(?<![\w^])[A-Za-z0-9)\]]\^(?:[A-Za-z0-9]|\{|\()/,
  "subscript in plain text, like x_i": /(?<![\w\\])[A-Za-z]_(?:[A-Za-z0-9]|\{[^}]*\})(?![\w])/,
  "Unicode super- or subscript, like x² or v₁": /[²³¹⁰-ₜ]/u,
  "Unicode math symbol, like ≤ × √ ∑ ∈ ℝ": /[∀-⋿℀-⅏×÷√]/u,
  "Greek letter in plain text": /[Α-Ωα-ω]/u,
  "recurrence in plain text, like T(n) = 2T(n/2) + n": /\b[TSCF]\s*\(\s*n(?:\s*[-/]\s*\w+)?\s*\)\s*=/,
  "log in plain text, like n log n": /(?<![A-Za-z])(?:n|\d+)?\s?(?:log|lg|ln)(?:_?\d+|₂)?\s?\(?[A-Za-z]\)?(?![A-Za-z])/,
  "LaTeX command with no delimiters": /\\(?:frac|sqrt|sum|prod|int|cdot|times|le|ge|leq|geq|neq|approx|alpha|beta|gamma|theta|Theta|Omega|lambda|sigma|mu|pi|infty|log|mathbb|mathbf|mathrm|text|begin|left|right|dots|ldots|cdots|to|in|\{|\}|\|)/,
  "dollar-delimited math": /\$[^$\n]*[\\^_][^$\n]*\$/,
  "markdown table": /\|\s*:?-{3,}/,
  "matrix written as nested brackets": /\[\s*\[[^\]]*\]\s*(?:,\s*\[[^\]]*\]\s*)+\]/,
};
const FORMULA = {
  matrix: /\\begin\{[a-zA-Z]*matrix\}|\\begin\{array\}/,
  "multi-line (aligned, cases)": /\\begin\{(?:aligned|align|cases|gathered)\*?\}/,
  "sum, product or integral": /\\(?:sum|prod|int)\b/,
  fraction: /\\[dt]?frac\b/,
  "asymptotic notation": /(?:\\(?:Theta|Omega|mathcal\{O\})|(?<![A-Za-z\\])O)\s*\(/,
};
// Commands SwiftMath (iOS) can't typeset. When one is used the whole formula falls back to its source.
const NOT_IN_SWIFTMATH = /\\(?:begin\{(?:aligned|align|array|gathered|split)\*?\}|operatorname|mathscr|boxed|underbrace|overbrace|tag|xrightarrow|xleftarrow|cancel|substack|bigl|bigr|Bigl|Bigr|middle|lVert|rVert|lvert|rvert|dfrac|tfrac|tbinom|dbinom|textcolor|color)\b/;
const LONG = 48; // characters of TeX that are unlikely to fit across a phone in one line

const db = new DatabaseSync(path, { readOnly: true });
const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
const SOURCES = [
  { table: "catalog_questions", label: (r) => (r.source && r.source !== "library" ? "private bank" : "library bank"), columns: "id, kind, prompt, options, reference, NULL AS why, figure, source" },
  { table: "questions", label: () => "course questions", columns: "id, kind, prompt, options, reference, why, figure, NULL AS source" },
  { table: "recall_questions", label: () => "recall questions", columns: "id, kind, prompt, options, reference, why, figure, NULL AS source" },
];

const counts = {};
const examples = {};
const totals = {};
const findings = [];
const commands = new Map();
const bump = (label, key, example) => {
  counts[label] ??= {};
  counts[label][key] = (counts[label][key] ?? 0) + 1;
  examples[key] ??= [];
  if (examples[key].length < 4 && !examples[key].some((e) => e.text === example.text)) examples[key].push(example);
};

for (const source of SOURCES) {
  if (!tables.has(source.table)) continue;
  for (const row of db.prepare(`SELECT ${source.columns} FROM ${source.table}`).iterate()) {
    const label = source.label(row);
    totals[label] = (totals[label] ?? 0) + 1;
    let options = [];
    try {
      options = row.options ? JSON.parse(row.options) : [];
    } catch {
      bump(label, "options are not valid JSON", { id: row.id, field: "options", text: String(row.options).slice(0, 160) });
    }
    const fields = [["prompt", row.prompt], ...options.map((o, i) => [`option ${i + 1}`, String(o)]), ["reference", row.reference], ["why", row.why]].filter(([, t]) => t);
    const kinds = new Set();
    for (const [field, text] of fields) {
      const { outside, formulas } = split(text);
      const note = (key) => {
        kinds.add(key);
        bump(label, key, { id: row.id, field, text: text.slice(0, 220) });
      };
      for (const [key, test] of Object.entries(OUTSIDE)) if (test.test(outside)) note(key);
      if (/\\\(|\\\)|\\\[|\\\]/.test(outside.replace(/\\\[[^\]]*$/, "\\["))) note("delimiter with no partner");
      if (formulas.length) note("LaTeX in \\( \\) or \\[ \\]");
      if (field.startsWith("option") && formulas.length === 1 && !outside.replace(/[\u0001\s.,;]/g, "")) note("an option that is only a formula");
      if (field.startsWith("option") && formulas.length && outside.replace(/[\u0001\s.,;]/g, "")) note("an option that mixes words and formulas");
      for (const { tex, display } of formulas) {
        if (display) note("display formula \\[ \\]");
        for (const [key, test] of Object.entries(FORMULA)) if (test.test(tex)) note(key);
        if (tex.length > LONG) note(`formula longer than ${LONG} characters`);
        if (NOT_IN_SWIFTMATH.test(tex)) note("uses a command the iOS typesetter lacks");
        for (const c of tex.match(/\\[a-zA-Z]+/g) ?? []) commands.set(c, (commands.get(c) ?? 0) + 1);
        try {
          katex.renderToString(tex, { output: "mathml", displayMode: display, throwOnError: true, trust: false, maxSize: 20, maxExpand: 200 });
        } catch (error) {
          note("KaTeX can't parse it");
          findings.push({ table: source.table, id: row.id, field, problem: String(error.message).slice(0, 140), tex });
        }
      }
    }
    if (row.figure) kinds.add("has a diagram");
    if (kinds.size) {
      counts[label] ??= {};
      if (kinds.size > (kinds.has("has a diagram") ? 1 : 0)) counts[label]["questions with any math"] = (counts[label]["questions with any math"] ?? 0) + 1;
      if (jsonOut) findings.push({ table: source.table, id: row.id, kinds: [...kinds] });
    }
  }
}

for (const [label, total] of Object.entries(totals)) {
  console.log(`\n${label}: ${total} questions`);
  for (const [key, n] of Object.entries(counts[label] ?? {}).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(6)}  ${key}`);
}
console.log("\nExamples");
for (const [key, list] of Object.entries(examples)) {
  console.log(`\n${key}`);
  for (const e of list) console.log(`  [${e.field}] ${e.text.replace(/\n/g, " ⏎ ")}`);
}
console.log(`\nLaTeX commands in use: ${[...commands].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(", ")}`);
if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify({ totals, counts, examples, findings, commands: Object.fromEntries(commands) }, null, 1));
  console.log(`\nWrote ${jsonOut}`);
}

// Drawings built from data: an array, a binary tree, a small table, growth curves and a recursion tree.
// A model can ask for one by describing it (`visual`), and the server draws it, so the picture is always
// well-formed, on brand and the same on every client. The output is plain SVG that passes src/figure.ts.

const INK = "#141414";
const PAPER = "#FBFBFB";
const YELLOW = "#F5D556";
const GREEN = "#469B5B";
const BLUE = "#5889F7";
const MUTED = "#70757E";
const SOFT = "#E2E4E8";
const FONT = "Inter Tight, system-ui, Helvetica, Arial, sans-serif";

export type Visual =
  | { type: "array"; values: string[]; pointers: { index: number; label: string }[]; highlight: number[] }
  | { type: "tree"; nodes: (string | null)[]; highlight: string[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "growth"; curves: Growth[]; highlight: Growth | null }
  | { type: "recursion_tree"; branches: number; shrink: "divide" | "subtract"; by: number; work: Work };

const GROWTHS = ["1", "log n", "sqrt n", "n", "n log n", "n^2", "n^3", "2^n", "n!"] as const;
export type Growth = (typeof GROWTHS)[number];
const WORKS = ["1", "log n", "n", "n^2"] as const;
type Work = (typeof WORKS)[number];

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (text: string) => escape(text).replace(/"/g, "&quot;");
const cell = (value: unknown, max = 24) => (typeof value === "string" || typeof value === "number" ? [...String(value).trim().replace(/\p{Cs}/gu, "")].slice(0, max).join("") : null);
const whole = (value: unknown, min: number, max: number) => (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null);

const SUPERSCRIPT: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", n: "ⁿ", k: "ᵏ", "-": "⁻" };
/** Plain-text math for a label inside a drawing, where nothing can typeset it: n^2 becomes n², sqrt n becomes √n. */
export function prettyMath(text: string) {
  return text
    .replace(/\\\(|\\\)/g, "")
    .replace(/\\(?:Theta|Omega|log|sqrt|cdot|times|le|ge)\b/g, (m) => ({ "\\Theta": "Θ", "\\Omega": "Ω", "\\log": "log", "\\sqrt": "√", "\\cdot": "·", "\\times": "×", "\\le": "≤", "\\ge": "≥" })[m] ?? m)
    .replace(/sqrt\s*\(?\s*([A-Za-z0-9]+)\s*\)?/g, "√$1")
    .replace(/√\{([^}]*)\}/g, "√$1")
    .replace(/\^\{([^}]*)\}|\^([A-Za-z0-9-]+)/g, (m, braced: string | undefined, bare: string | undefined) => {
      const raised = [...(braced ?? bare ?? "")].map((c) => SUPERSCRIPT[c]);
      return raised.every(Boolean) ? raised.join("") : m;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** A visual a model or an author described, checked and trimmed to what can be drawn. Null when it can't be. */
export function parseVisual(input: unknown): Visual | null {
  let data = input;
  if (typeof data === "string") {
    if (!data.trim()) return null;
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== "object") return null;
  const v = data as Record<string, unknown>;
  const list = (value: unknown) => (Array.isArray(value) ? value : []);

  if (v.type === "array") {
    const values = list(v.values).map((x) => cell(x, 6));
    if (values.length < 2 || values.length > 12 || values.some((x) => x === null || x === "")) return null;
    const index = (x: unknown) => whole(x, 0, values.length - 1);
    const pointers = list(v.pointers)
      .map((p) => (p && typeof p === "object" ? { index: index((p as Record<string, unknown>).index), label: cell((p as Record<string, unknown>).label, 10) } : null))
      .filter((p): p is { index: number; label: string } => !!p && p.index !== null && !!p.label)
      .slice(0, 3);
    return { type: "array", values: values as string[], pointers, highlight: list(v.highlight).map(index).filter((i): i is number => i !== null) };
  }
  if (v.type === "tree") {
    const nodes = list(v.nodes).map((x) => (x === null ? null : cell(x, 5)));
    while (nodes.length && nodes[nodes.length - 1] === null) nodes.pop();
    if (nodes.length < 2 || nodes.length > 31 || !nodes[0] || nodes.some((x) => x === "")) return null;
    // A node needs its parent.
    if (nodes.some((x, i) => i > 0 && x !== null && nodes[(i - 1) >> 1] === null)) return null;
    return { type: "tree", nodes, highlight: list(v.highlight).map((x) => cell(x, 5)).filter((x): x is string => !!x) };
  }
  if (v.type === "table") {
    const columns = list(v.columns).map((x) => cell(x));
    if (columns.length < 2 || columns.length > 5 || columns.some((x) => !x)) return null;
    const rows = list(v.rows).map((row) => list(row).map((x) => cell(x)));
    if (!rows.length || rows.length > 6 || rows.some((row) => row.length !== columns.length || row.some((x) => x === null))) return null;
    return { type: "table", columns: columns as string[], rows: rows as string[][] };
  }
  if (v.type === "growth") {
    const curves = [...new Set(list(v.curves).filter((x): x is Growth => GROWTHS.includes(x as Growth)))];
    if (curves.length < 2 || curves.length > 5) return null;
    return { type: "growth", curves, highlight: curves.includes(v.highlight as Growth) ? (v.highlight as Growth) : null };
  }
  if (v.type === "recursion_tree") {
    const branches = whole(v.branches, 1, 4);
    const by = whole(v.by, 1, 4);
    if (!branches || !by || (v.shrink !== "divide" && v.shrink !== "subtract") || !WORKS.includes(v.work as Work)) return null;
    if (v.shrink === "divide" && by < 2) return null;
    return { type: "recursion_tree", branches, shrink: v.shrink, by, work: v.work as Work };
  }
  return null;
}

const svg = (width: number, height: number, label: string, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${attr(label)}" font-family="${FONT}">${body}</svg>`;
const text = (x: number, y: number, content: string, extra = "") =>
  `<text x="${round(x)}" y="${round(y)}" text-anchor="middle" dominant-baseline="central" fill="${INK}" ${extra}>${escape(content)}</text>`;
const round = (n: number) => Math.round(n * 10) / 10;

function arraySvg(v: Extract<Visual, { type: "array" }>) {
  const size = v.values.length > 8 ? 56 : 72;
  const top = v.pointers.length ? 78 : 16;
  const width = v.values.length * size + 32;
  let body = "";
  v.values.forEach((value, i) => {
    const x = 16 + i * size;
    body += `<rect x="${x + 3}" y="${top}" width="${size - 6}" height="${size - 6}" rx="12" fill="${v.highlight.includes(i) ? YELLOW : SOFT}"/>`;
    body += text(x + size / 2, top + (size - 6) / 2, value, `font-size="${value.length > 3 ? 20 : 26}" font-weight="600"`);
    body += text(x + size / 2, top + size + 14, String(i), `font-size="15" fill-opacity="0.55"`);
  });
  // Two pointers on one cell share its arrow.
  const at = new Map<number, string[]>();
  for (const p of v.pointers) at.set(p.index, [...(at.get(p.index) ?? []), p.label]);
  for (const [index, labels] of at) {
    const x = 16 + index * size + size / 2;
    body += text(x, 22, labels.join(", "), `font-size="18" font-weight="600"`);
    body += `<path d="M${x} 38 L${x} 62 M${x - 7} 54 L${x} 64 L${x + 7} 54" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  return svg(width, top + size + 30, altOf(v), body);
}

function treeSvg(v: Extract<Visual, { type: "tree" }>) {
  const depth = Math.floor(Math.log2(v.nodes.length)) + 1;
  const leaves = 2 ** (depth - 1);
  const gap = depth >= 5 ? 44 : depth === 4 ? 62 : 84;
  const width = Math.max(320, leaves * gap + 40);
  const r = depth >= 5 ? 19 : 26;
  const place = (i: number) => {
    const level = Math.floor(Math.log2(i + 1));
    const slot = i + 1 - 2 ** level;
    return { x: ((slot + 0.5) / 2 ** level) * width, y: 40 + level * 84 };
  };
  let edges = "";
  let nodes = "";
  v.nodes.forEach((value, i) => {
    if (value === null) return;
    const p = place(i);
    if (i > 0) {
      const parent = place((i - 1) >> 1);
      edges += `<line x1="${round(parent.x)}" y1="${parent.y}" x2="${round(p.x)}" y2="${p.y}" stroke="${INK}" stroke-width="3" stroke-opacity="0.35"/>`;
    }
    nodes += `<circle cx="${round(p.x)}" cy="${p.y}" r="${r}" fill="${v.highlight.includes(value) ? YELLOW : SOFT}"/>`;
    nodes += text(p.x, p.y, value, `font-size="${value.length > 2 || depth >= 5 ? 17 : 22}" font-weight="600"`);
  });
  return svg(width, 40 + (depth - 1) * 84 + 44, altOf(v), edges + nodes);
}

function tableSvg(v: Extract<Visual, { type: "table" }>) {
  const rows = [v.columns, ...v.rows].map((row) => row.map(prettyMath));
  const widths = v.columns.map((_, c) => Math.max(...rows.map((row) => row[c]!.length)) * 11 + 36);
  const width = widths.reduce((a, b) => a + b, 0);
  const rowHeight = 48;
  let body = `<rect x="0" y="0" width="${width}" height="${rowHeight}" rx="12" fill="${INK}"/>`;
  rows.forEach((row, r) => {
    if (r > 0 && r % 2 === 0) body += `<rect x="0" y="${r * rowHeight}" width="${width}" height="${rowHeight}" rx="12" fill="${SOFT}" fill-opacity="0.6"/>`;
    let x = 0;
    row.forEach((value, c) => {
      body += `<text x="${x + 18}" y="${r * rowHeight + rowHeight / 2}" dominant-baseline="central" font-size="18" font-weight="${r === 0 || c === 0 ? 600 : 400}" fill="${r === 0 ? PAPER : INK}">${escape(value)}</text>`;
      x += widths[c]!;
    });
  });
  return svg(width, rows.length * rowHeight, altOf(v), body);
}

const FUNCTIONS: Record<Growth, (n: number) => number> = {
  "1": () => 1,
  "log n": (n) => Math.log2(n),
  "sqrt n": (n) => Math.sqrt(n),
  n: (n) => n,
  "n log n": (n) => n * Math.log2(n),
  "n^2": (n) => n * n,
  "n^3": (n) => n ** 3,
  "2^n": (n) => 2 ** n,
  "n!": (n) => {
    // The gamma function between whole numbers, close enough for a curve.
    let product = 1;
    for (let k = 2; k <= Math.floor(n); k++) product *= k;
    return product * (Math.floor(n) + 1) ** (n - Math.floor(n));
  },
};

function growthSvg(v: Extract<Visual, { type: "growth" }>) {
  const W = 480, H = 330, left = 36, right = 370, top = 44, bottom = 290;
  // log n and the square root of n only pull apart further out.
  const N = v.curves.includes("log n") && v.curves.includes("sqrt n") ? 48 : 12;
  const order = [...v.curves].sort((a, b) => GROWTHS.indexOf(a) - GROWTHS.indexOf(b));
  const ends = order.map((g) => FUNCTIONS[g](N)).sort((a, b) => a - b);
  // Tall enough for the middle curves to be read, with the fastest ones leaving through the top.
  const ceiling = Math.max(4, Math.min(ends[ends.length - 1]!, ends[Math.max(0, ends.length - 2)]! * 1.15, ends[Math.floor((ends.length - 1) / 2)]! * 4));
  const px = (n: number) => left + ((n - 1) / (N - 1)) * (right - left);
  const py = (y: number) => bottom - (Math.min(y, ceiling) / ceiling) * (bottom - top);

  let body = `<path d="M${left} ${top - 14} L${left} ${bottom} L${right + 16} ${bottom}" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
  body += text(right + 16, bottom + 24, "n", `font-size="22" font-style="italic"`) + `<text x="${left - 14}" y="${top - 26}" font-size="18" fill="${INK}" fill-opacity="0.6">steps</text>`;
  const labels: { x: number; y: number; growth: Growth; side: "right" | "top" }[] = [];
  for (const growth of order) {
    const f = FUNCTIONS[growth];
    const points: string[] = [];
    let exit: { x: number; y: number } | null = null;
    for (let step = 0; step <= 110; step++) {
      const n = 1 + (step / 110) * (N - 1);
      const y = f(n);
      if (y > ceiling) {
        // Stop where the curve leaves the top, found between this sample and the last one.
        let low = n - (N - 1) / 110, high = n;
        for (let i = 0; i < 20; i++) {
          const mid = (low + high) / 2;
          if (f(mid) > ceiling) high = mid;
          else low = mid;
        }
        exit = { x: px(high), y: top };
        points.push(`${round(exit.x)},${top}`);
        break;
      }
      points.push(`${round(px(n))},${round(py(y))}`);
    }
    const chosen = growth === v.highlight;
    body += `<polyline points="${points.join(" ")}" fill="none" stroke="${chosen ? GREEN : v.highlight ? MUTED : BLUE}" stroke-width="${chosen ? 6 : 3.5}" stroke-linecap="round" stroke-linejoin="round"/>`;
    labels.push(exit ? { ...exit, growth, side: "top" } : { x: right, y: py(f(N)), growth, side: "right" });
  }
  // Labels at the right edge are spread apart from the bottom up; labels along the top from right to left.
  const atRight = labels.filter((l) => l.side === "right").sort((a, b) => b.y - a.y);
  atRight.forEach((l, i) => {
    if (i > 0) l.y = Math.min(l.y, atRight[i - 1]!.y - 28);
  });
  const atTop = labels.filter((l) => l.side === "top").sort((a, b) => b.x - a.x);
  atTop.forEach((l, i) => {
    if (i > 0) l.x = Math.min(l.x, atTop[i - 1]!.x - 62);
  });
  // Keep clear of the axis title in the corner.
  [...atTop].reverse().forEach((l, i, list) => {
    l.x = Math.max(l.x, i === 0 ? left + 78 : list[i - 1]!.x + 62);
  });
  for (const l of labels) {
    const chosen = l.growth === v.highlight;
    const style = `font-size="23" font-weight="${chosen ? 800 : 600}" fill="${chosen ? GREEN : INK}"`;
    body += l.side === "right"
      ? `<text x="${right + 12}" y="${round(l.y)}" dominant-baseline="central" ${style}>${escape(prettyMath(l.growth))}</text>`
      : `<text x="${round(l.x)}" y="${top - 12}" text-anchor="middle" ${style}>${escape(prettyMath(l.growth))}</text>`;
  }
  return svg(W, H, altOf(v), body);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
/** The work done across one level of the tree, as a label. */
function levelWork(v: Extract<Visual, { type: "recursion_tree" }>, level: number) {
  const count = v.branches ** level;
  if (v.shrink === "subtract") {
    const size = level === 0 ? "n" : `n − ${level * v.by}`;
    const each = v.work === "1" ? "1" : v.work === "n" ? size : v.work === "n^2" ? `(${size})²` : `log(${size})`;
    return count === 1 ? each.replace(/^\((.*)\)²$/, level === 0 ? "$1²" : "($1)²") : v.work === "1" ? String(count) : `${count} × ${each}`;
  }
  if (v.work === "1") return String(count);
  if (v.work === "log n") return level === 0 ? "log n" : `${count === 1 ? "" : `${count} × `}log(n/${v.by ** level})`;
  const power = v.work === "n" ? 1 : 2;
  const down = v.by ** (level * power);
  const shared = gcd(count, down);
  const up = count / shared, under = down / shared;
  const n = power === 1 ? "n" : "n²";
  return `${up === 1 ? "" : up}${n}${under === 1 ? "" : `/${under}`}`;
}

function recursionSvg(v: Extract<Visual, { type: "recursion_tree" }>) {
  const W = 480, treeWidth = 310, rowGap = 84;
  const size = (level: number) => (level === 0 ? "n" : v.shrink === "divide" ? `n/${v.by ** level}` : `n − ${level * v.by}`);
  let body = text(treeWidth / 2, 18, "size of each call", `font-size="17" fill-opacity="0.6"`) + text(W - 80, 18, "work per level", `font-size="17" fill-opacity="0.6"`);
  let above: number[] = [];
  for (let level = 0; level < 3; level++) {
    const total = v.branches ** level;
    const shown = Math.min(total, 4);
    const y = 62 + level * rowGap;
    const xs = Array.from({ length: shown }, (_, i) => ((i + 0.5) / shown) * treeWidth);
    xs.forEach((x, i) => {
      if (level > 0) {
        const parent = above[Math.min(above.length - 1, Math.floor((i * above.length) / shown))]!;
        body += `<line x1="${round(parent)}" y1="${y - rowGap + 22}" x2="${round(x)}" y2="${y - 22}" stroke="${INK}" stroke-width="3" stroke-opacity="0.35"/>`;
      }
      const label = total > shown && i === shown - 1 ? "…" : size(level);
      body += `<rect x="${round(x - 35)}" y="${y - 22}" width="70" height="44" rx="22" fill="${level === 0 ? YELLOW : SOFT}"/>` + text(x, y, label, `font-size="${label.length > 5 ? 17 : 21}" font-weight="600"`);
    });
    above = xs;
    body += text(W - 80, y, levelWork(v, level), `font-size="22" font-weight="600"`);
  }
  const y = 62 + 3 * rowGap - 30;
  const depth = v.shrink === "divide" ? `about log${v.by === 2 ? "₂" : v.by === 3 ? "₃" : "₄"} n levels` : v.by === 1 ? "n levels" : `about n/${v.by} levels`;
  body += text(treeWidth / 2, y, "⋮", `font-size="26"`) + text(W - 80, y, "⋮", `font-size="26"`) + text(treeWidth / 2, y + 36, depth, `font-size="19" fill-opacity="0.7"`);
  return svg(W, y + 60, altOf(v), body);
}

/** One sentence that says what the drawing shows, for screen readers. */
export function altOf(v: Visual): string {
  switch (v.type) {
    case "array": {
      const pointers = v.pointers.map((p) => `${p.label} at index ${p.index}`).join(" and ");
      return `An array of ${v.values.length} values: ${v.values.join(", ")}.${pointers ? ` Pointers: ${pointers}.` : ""}`;
    }
    case "tree":
      return `A binary tree, level by level: ${v.nodes.map((x) => x ?? "empty").join(", ")}.`;
    case "table":
      return `A table with columns ${v.columns.join(", ")}. ${v.rows.map((row) => row.map(prettyMath).join(", ")).join("; ")}.`;
    case "growth":
      return `Growth curves for ${v.curves.map(prettyMath).join(", ")} as n grows${v.highlight ? `, with ${prettyMath(v.highlight)} marked` : ""}.`;
    case "recursion_tree": {
      const calls = `${v.branches === 1 ? "one call" : `${v.branches} calls`} of size ${v.shrink === "divide" ? `n/${v.by}` : `n − ${v.by}`}`;
      return `A recursion tree: each call makes ${calls}. Work per level: ${[0, 1, 2].map((l) => levelWork(v, l)).join(", then ")}.`;
    }
  }
}

/** The drawing and its description. */
export function drawVisual(v: Visual): { figure: string; figure_alt: string } {
  const figure = v.type === "array" ? arraySvg(v) : v.type === "tree" ? treeSvg(v) : v.type === "table" ? tableSvg(v) : v.type === "growth" ? growthSvg(v) : recursionSvg(v);
  return { figure, figure_alt: altOf(v) };
}

// ---- Drawings worked out from a question's own text, shown with the verdict ----

const plainOf = (tex: string) =>
  tex
    .replace(/\\\(|\\\)|\\\[|\\\]/g, " ")
    .replace(/\\(?:left|right|,|;|!)/g, "")
    .replace(/\\(Theta|Omega)/g, (_, name: string) => (name === "Theta" ? "Θ" : "Ω"))
    .replace(/\\mathcal\{O\}/g, "O")
    .replace(/\\log/g, "log")
    .replace(/\\sqrt\{([^}]*)\}/g, "sqrt($1)")
    .replace(/\\(?:cdot|times)/g, "*")
    .replace(/\^\{([^}]*)\}/g, "^$1")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The growth class an expression such as "100n^2", "n log n" or "sqrt(n)" belongs to. */
function growthOf(expression: string): Growth | null {
  const e = expression.toLowerCase().replace(/\s+/g, "").replace(/[*·]/g, "").replace(/log_?2/g, "log").replace(/lg|ln/g, "log").replace(/log\(n\)/g, "logn").replace(/^\d+(?=[a-z(√])/, "");
  const known: Record<string, Growth> = {
    "1": "1", logn: "log n", "sqrt(n)": "sqrt n", sqrtn: "sqrt n", "√n": "sqrt n", "n^0.5": "sqrt n", "n^1/2": "sqrt n", n: "n", nlogn: "n log n", "n^2": "n^2", "n²": "n^2",
    "n^3": "n^3", "n³": "n^3", "2^n": "2^n", "2ⁿ": "2^n", "n!": "n!",
  };
  return known[e] ?? null;
}
const BOUND = /(?<![A-Za-z])[OΘΩ]\(((?:[^()]|\([^()]*\))*)\)/gu;
/** Every growth class named in O(…), Θ(…) or Ω(…) in a text. */
function boundsIn(text: string): Growth[] {
  return [...plainOf(text).matchAll(BOUND)].map((m) => growthOf(m[1]!)).filter((g): g is Growth => !!g);
}
/** The class of a text that is nothing but a bound or a growth function, such as "Θ(n log n)" or "2^n". */
function wholeGrowth(text: string): Growth | null {
  const plain = plainOf(text);
  const bound = plain.match(/^[OΘΩ]\(((?:[^()]|\([^()]*\))*)\)$/u);
  return growthOf(bound ? bound[1]! : plain);
}

// The work has to be all there is: what follows it is the end, punctuation or a word, never more of the formula.
const RECURRENCE = /T\(n\)\s*=\s*(\d*)\s*T\(n\s*([/−-])\s*(\d+)\)\s*\+\s*(?:[OΘ]\()?\s*(1|n\^2|n²|n|log n)(?=\)?(?:\s*$|\s*[.,;:?](?!\d)|\s+(?!(?:log|lg|ln|sqrt|exp|times|mod|plus|minus|over)\b)[A-Za-z]{2}))/u;
function recurrenceIn(text: string): Visual | null {
  const m = plainOf(text).match(RECURRENCE);
  if (!m) return null;
  return parseVisual({ type: "recursion_tree", branches: Number(m[1] || 1), shrink: m[2] === "/" ? "divide" : "subtract", by: Number(m[3]), work: m[4] === "n²" ? "n^2" : m[4] });
}

/**
 * A drawing that explains the answer, or null. It is built from the question's text, so it can only be shown
 * once the answer has been given: a recursion tree for a recurrence, or growth curves with the right class marked.
 */
export function explainVisual(q: { prompt: string; options: string[] | null; correct_index: number | null; reference: string | null }): Visual | null {
  const right = q.options && q.correct_index !== null ? q.options[q.correct_index] ?? null : null;
  const tree = (right && recurrenceIn(right)) || recurrenceIn(q.prompt);
  if (tree) return tree;
  if (q.options && right) {
    const classes = q.options.map(wholeGrowth);
    if (classes.every(Boolean) && new Set(classes).size >= 2) {
      return parseVisual({ type: "growth", curves: [...new Set(classes)], highlight: wholeGrowth(right) });
    }
  }
  const named = [...new Set([...boundsIn(q.prompt), ...(right ? boundsIn(right) : []), ...boundsIn(q.reference ?? "")])];
  const marked = right ? boundsIn(right) : [];
  return named.length >= 2 ? parseVisual({ type: "growth", curves: named.slice(0, 5), highlight: marked.length === 1 ? marked[0] : null }) : null;
}

/** A question's options as stored, a JSON array or null. */
export function optionsOf(stored: string | null): string[] | null {
  if (!stored) return null;
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.map(String) : null;
  } catch {
    return null;
  }
}

/** The figure to show with a verdict, or nulls. */
export function explainFigure(q: Parameters<typeof explainVisual>[0]): { figure: string | null; figure_alt: string | null } {
  const visual = explainVisual(q);
  return visual ? drawVisual(visual) : { figure: null, figure_alt: null };
}

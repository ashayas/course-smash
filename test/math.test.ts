import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeMath, normalizeQuestion, sameContent } from "../src/math";
import { sanitizeSvg } from "../src/figure";
import { drawVisual, explainFigure, explainVisual, parseVisual, prettyMath } from "../src/schematic";
import { SAMPLES } from "../scripts/math/samples.mjs";

type Text = { prompt: string; options?: string[]; reference: string };
type Sample = { id: string; answer?: number; raw?: Text; clean: Text; visual?: unknown; explains?: string };
const samples = SAMPLES as Sample[];
const fields = (t: Text) => ({ prompt: t.prompt, options: t.options ?? null, reference: t.reference });

test("every sample as a model wrote it becomes the stored form", () => {
  for (const s of samples.filter((x) => x.raw)) {
    assert.deepEqual(normalizeQuestion(fields(s.raw!)), fields(s.clean), s.id);
  }
});

test("text that is already right is left exactly as it is", () => {
  for (const s of samples) {
    assert.deepEqual(normalizeQuestion(fields(s.clean)), fields(s.clean), s.id);
    const twice = normalizeQuestion(normalizeQuestion(fields(s.raw ?? s.clean)));
    assert.deepEqual(twice, fields(s.clean), `${s.id} twice`);
  }
});

test("code, prices, units and file paths are not math", () => {
  for (const text of [
    "Set max_tokens to 256 and top_p = 0.9, then compute 2 ** 10.",
    "Input costs $3 per million tokens and output $15.",
    "Input is 3,000 × $3/M = $0.009.",
    "x ** 2 and a ^ b in C, arr[i] = arr[i-1] + 1",
    "A 10 kΩ resistor, a 5 μs delay, 0.2 N·m of torque and 9.8 m/s² of gravity.",
    "A pod asks for 1500m of CPU and the limit is max(1500m, 1200m).",
    String.raw`It ran C:\Users\Public\svc.exe and printed \n and \u0436.`,
    "The log a user sees, e.g. this one, i.e. that one.",
    "Use `n^2` and `x_i` as written. See https://example.com/a_b^c.",
    "You can compute W0 + (α/r)BA once, and 4.9e9 / 1024³ ≈ 4.6.",
    "Water is H₂O and the gas is CO₂.",
    "NFKC folds ₂ and ² into a plain 2, so x² arrives as x2.",
    "The cost is O(number of nodes).",
  ]) {
    assert.equal(normalizeMath(text), text);
  }
});

test("plain-text math becomes LaTeX", () => {
  const cases: [string, string][] = [
    ["It runs in O(n*m) or O(V + E) time.", String.raw`It runs in \(O(n\cdot m)\) or \(O(V + E)\) time.`],
    ["Use f(x) = x^2 + 1 here.", String.raw`Use \(f(x) = x^2 + 1\) here.`],
    ["That is about 2.15 x 10^9 bytes.", String.raw`That is about \(2.15 \times 10^9\) bytes.`],
    ["Raising α to 0.9 helps, and ΔW is small.", String.raw`Raising \(\alpha\) to 0.9 helps, and \(\Delta W\) is small.`],
    ["When θ1 = 90 degrees.", String.raw`When \(\theta_1 = 90\) degrees.`],
    ["It takes log n levels and n log n time.", String.raw`It takes \(\log n\) levels and \(n \log n\) time.`],
    ["The speed-up is (1 - 0.8^5) / 0.2 overall.", String.raw`The speed-up is \((1 - 0.8^5) / 0.2\) overall.`],
    ["$$E = mc^2$$", String.raw`\[E = mc^2\]`],
  ];
  for (const [before, after] of cases) assert.equal(normalizeMath(before), after);
});

test("a rewrite that would change a letter or a digit is refused", () => {
  assert.ok(sameContent("O(n^2) and Θ(n log n)", String.raw`\(O(n^2)\) and \(\Theta(n \log n)\)`));
  assert.ok(sameContent("v₁ in ℝⁿ", String.raw`\(v_1\) in \(\mathbb{R}^n\)`));
  assert.ok(!sameContent("O(n^2)", String.raw`\(O(n^3)\)`));
  assert.ok(!sameContent("2^31", String.raw`\(2^{13}\)`));
});

test("options keep their order, and stay distinct", () => {
  const q = normalizeQuestion({ prompt: "Pick one.", options: ["Θ(n)", "Θ(n^2)", "O(n)", "O(n^2)"], reference: "Θ(n^2)." });
  assert.deepEqual(q.options, [String.raw`\(\Theta(n)\)`, String.raw`\(\Theta(n^2)\)`, String.raw`\(O(n)\)`, String.raw`\(O(n^2)\)`]);
});

test("every drawing is plain SVG the figure sanitizer accepts", () => {
  const visuals = [
    ...samples.filter((s) => s.visual).map((s) => s.visual),
    { type: "growth", curves: ["1", "log n", "sqrt n", "n", "n!"], highlight: "n" },
    { type: "recursion_tree", branches: 3, shrink: "divide", by: 2, work: "n^2" },
    { type: "recursion_tree", branches: 2, shrink: "subtract", by: 1, work: "1" },
    { type: "tree", nodes: Array.from({ length: 31 }, (_, i) => i + 1) },
    { type: "array", values: Array.from({ length: 12 }, (_, i) => i * 11), highlight: [3], pointers: [{ index: 3, label: "mid" }, { index: 3, label: "lo" }] },
  ];
  for (const input of visuals) {
    const visual = parseVisual(input);
    assert.ok(visual, JSON.stringify(input));
    const { figure, figure_alt } = drawVisual(visual);
    assert.equal(sanitizeSvg(figure), figure, `the sanitizer changed a ${visual.type}`);
    assert.ok(figure_alt.length > 10 && !figure.includes("NaN") && !figure.includes("undefined"));
  }
});

test("a visual that can't be drawn is dropped", () => {
  for (const bad of [null, "", "not json", { type: "pie" }, { type: "array", values: [1] }, { type: "tree", nodes: [1, null, 3, 4] }, { type: "table", columns: ["a", "b"], rows: [["only one"]] }, { type: "growth", curves: ["n"] }, { type: "recursion_tree", branches: 9, shrink: "divide", by: 2, work: "n" }]) {
    assert.equal(parseVisual(bad), null, JSON.stringify(bad));
  }
  assert.equal(parseVisual('{"type":"array","values":[3,"<b>",5]}')?.type, "array");
  assert.ok(!drawVisual(parseVisual({ type: "array", values: [3, "<b>", 5] })!).figure.includes("<b>"));
});

test("the verdict's drawing comes from the question, and only where one fits", () => {
  for (const s of samples) {
    const visual = explainVisual({ prompt: s.clean.prompt, options: s.clean.options ?? null, correct_index: s.answer ?? null, reference: s.clean.reference });
    assert.equal(visual?.type, s.explains, s.id);
    // The same drawing whether the text was normalised or not.
    if (s.raw) assert.deepEqual(explainVisual({ prompt: s.raw.prompt, options: s.raw.options ?? null, correct_index: s.answer ?? null, reference: s.raw.reference }), visual, `${s.id} raw`);
  }
  const bound = explainVisual({ prompt: "Which is the tight bound?", options: ["Θ(n^3)", "Θ(n log n)", "Θ(n^2)", "Θ(n)"], correct_index: 2, reference: "" });
  assert.deepEqual(bound, { type: "growth", curves: ["n^3", "n log n", "n^2", "n"], highlight: "n^2" });
  assert.deepEqual(explainFigure({ prompt: "What is 2 + 2?", options: ["3", "4", "5", "6"], correct_index: 1, reference: "4" }), { figure: null, figure_alt: null });
});

test("math in a drawing's labels is written with real characters", () => {
  assert.equal(prettyMath("O(n^2)"), "O(n²)");
  assert.equal(prettyMath(String.raw`\(\Theta(n \log n)\)`), "Θ(n log n)");
  assert.equal(prettyMath("sqrt n"), "√n");
  assert.equal(prettyMath("2^n"), "2ⁿ");
});

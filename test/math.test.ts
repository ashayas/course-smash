import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeMath, normalizeQuestion, sameContent, showQuestion } from "../src/math";
import { GREEK } from "../src/formula";
import { sanitizeSvg } from "../src/figure";
import { drawVisual, explainFigure, explainVisual, parseVisual, prettyMath } from "../src/schematic";
import { answerQuestion, courseView } from "../src/agent";
import { answerRecall, today } from "../src/recall";
import { DAY, ZONE, makeEnv, usualLearner } from "./world";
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

const r = String.raw;
test("LaTeX and Unicode math with no delimiters is typeset as whole formulas", () => {
  const cases: [string, string][] = [
    [r`The norm \|v\| = \sqrt{v_1^2 + v_2^2} is never negative.`, r`The norm \(\|v\| = \sqrt{v_1^2 + v_2^2}\) is never negative.`],
    [r`By the triangle inequality, \|u + v\| \le \|u\| + \|v\|, so it holds.`, r`By the triangle inequality, \(\|u + v\| \le \|u\| + \|v\|\), so it holds.`],
    [r`The mean is \frac{1}{n}\sum_{i=1}^{n} x_i, which is unbiased.`, r`The mean is \(\frac{1}{n}\sum_{i=1}^{n} x_i\), which is unbiased.`],
    [r`The matrix \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix} is invertible.`, r`The matrix \(\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}\) is invertible.`],
    [r`\text{softmax}(z)_i = \frac{e^{z_i}}{\sum_j e^{z_j}}`, r`\(\text{softmax}(z)_i = \frac{e^{z_i}}{\sum_j e^{z_j}}\)`],
    [r`the set \{1, 2, 3\} has size 3`, r`the set \(\{1, 2, 3\}\) has size 3`],
    [r`a 3 \times 4 matrix times a 4 \times 2 matrix`, r`a \(3 \times 4\) matrix times a \(4 \times 2\) matrix`],
    ["Gradient descent: θ_{t+1} = θ_t − η∇L(θ_t)", r`Gradient descent: \(\theta_{t+1} = \theta_t - \eta\nabla L(\theta_t)\)`],
    ["‖v‖₂ = √(x² + y²)", r`\(\|v\|_2 = \sqrt{x^2 + y^2}\)`],
    ["det(A - λI) = 0", r`\(\det(A - \lambda I) = 0\)`],
    ["x² − 5x + 6 = 0", r`\(x^2 - 5x + 6 = 0\)`],
    ["E[X] = Σ x p(x)", r`\(E[X] = \sum x p(x)\)`],
    [r`50\% of users`, "50% of users"],
  ];
  for (const [before, after] of cases) {
    assert.equal(normalizeMath(before), after);
    assert.equal(normalizeMath(after), after, "a second pass changes nothing");
  }
});

test("names, code, patterns and notation typed for plain text are left whole", () => {
  for (const text of [
    "max_tokens=256, top_k, user_id and __init__", "for (int i = 0; i < n; i++) sum += a[i];", "kubectl get pods -n kube-system",
    "It is x86_64 on an H100, 5x faster for 3/4 of users, at p99 < 200 ms.", "$5 and $10 per seat, so $15 total",
    r`The path C:\temp\new and the share \\server\text\logs`, r`grep 'a\|b' matches either, and \{2,3\} repeats`, r`Use \d+, \w and \bword\b.`,
    "The student f_theta(x_{t_n}, t) is compared with pi_old(y_t).".replace("y_t", "y"), "W1 ∩ W2 = {X}", "h(k1) = h(k2) when k1 = k2", "a 32x32 tile",
    r`the answer goes in \boxed{}`, "Water is 2H₂ + O₂ → 2H₂O.",
  ]) assert.equal(normalizeMath(text), text);
});

test("LaTeX damaged by JSON escapes is repaired", () => {
  assert.equal(normalizeMath("\frac{1}{2} \times \theta"), r`\(\frac{1}{2} \times \theta\)`);
  assert.equal(normalizeMath(r`It is \\(x^2\\) here.`), r`It is \(x^2\) here.`);
  assert.equal(normalizeMath("one\ttwo\nthree"), "one\ttwo\nthree");
});

test("a question stored as raw LaTeX is served typeset, in a course and in recall, and the data is not touched", async () => {
  const env = makeEnv();
  const now = Date.now();
  await usualLearner(env, now - 10 * DAY);
  const bare = samples.find((s) => s.id === "norm-bare")!;
  const stored = [bare.raw!.prompt, JSON.stringify(bare.raw!.options), bare.answer!, bare.raw!.reference];
  for (const table of ["questions", "catalog_questions"]) await env.DB.prepare(`UPDATE ${table} SET kind = 'mcq', prompt = ?, options = ?, correct_index = ?, reference = ?`).bind(...stored).run();
  const plain = (text: string) => text.replace(/\\\([\s\S]+?\\\)/g, "");
  const check = (q: { prompt: string; options: string[] | null }) => {
    assert.equal(q.prompt, bare.clean.prompt);
    assert.deepEqual([...q.options!].sort(), [...bare.clean.options!].sort());
  };

  const course = (await courseView(env, "c1", null))!;
  const open = course.current_question!;
  check(open);
  const result = await answerQuestion(env, open.id, "0", null, ZONE);
  assert.equal(result.verdict, "incorrect");
  assert.equal(result.response, bare.clean.options![0]);
  assert.equal(result.feedback, bare.clean.reference);

  const day = await today(env, null, ZONE, now);
  const asked = day.recall.question!;
  check(asked);
  const right = asked.options!.indexOf(bare.clean.options![bare.answer!]!);
  const answered = await answerRecall(env, null, asked.id, String(right), ZONE, now);
  assert.equal(answered.result.verdict, "correct");
  assert.equal(answered.result.response, bare.clean.options![bare.answer!]);
  assert.ok(!/[\\_^]/.test(plain(answered.result.feedback!)));

  const kept = (await env.DB.prepare("SELECT DISTINCT prompt FROM questions").all<{ prompt: string }>()).results;
  assert.deepEqual(kept.map((k) => k.prompt), [bare.raw!.prompt]);
});

test("a power is never cut in the middle of its number", () => {
  assert.equal(normalizeMath("It decays as x^-1.5 here."), r`It decays as \(x^{-1.5}\) here.`);
  for (const text of ["x^-1.5", "n^2.81", "O(n^2.81)", "e^{-0.5}", "2^-1.5 + 1", "x^1.5.2"]) assert.ok(!/\\\)[.,]?\d/.test(normalizeMath(text)), normalizeMath(text));
});

test("code and paths keep their dollars and backslashes, and one pass is enough", () => {
  for (const text of ["Run `$x^2$` in the shell.", r`Open \\alpha\docs now.`, r`Copy C:\temp\new there.`, "Match `\\\\(x\\\\)` exactly.", "Run:\n```bash\necho $x^2$\n```", r`Open "\\alpha\docs" now.`]) assert.equal(normalizeMath(text), text);
  const once = normalizeMath(r`It is \\\\(x^2\\\\) here.`);
  assert.equal(once, r`It is \(x^2\) here.`);
  assert.equal(normalizeMath(once), once);
});

test("an inline formula is always on one line, as the clients read it", () => {
  for (const text of ["x = x²\n+ 1", "So \\(a +\nb\\) holds."]) assert.ok(!/\\\([^)]*\n/.test(normalizeMath(text)), JSON.stringify(normalizeMath(text)));
});

test("a long list of formulas is read quickly, and a far longer one is left alone", () => {
  const long = "x², ".repeat(1900) + "x²";
  const start = performance.now();
  assert.notEqual(normalizeMath(long), long);
  assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
  assert.equal(normalizeMath(long.repeat(20)), long.repeat(20));
});

test("the verdict's text never changes how the options read", () => {
  const q = { prompt: "Which one grows with n?", options: ["n", "m", "k", "j"], reference: "It is n." };
  assert.deepEqual(showQuestion({ ...q, feedback: r`Since \(n\) grows.` }).options, showQuestion(q).options);
});

test("a recursion tree is only drawn for work it can show", () => {
  const drawn = (prompt: string) => explainVisual({ prompt, options: null, correct_index: null, reference: null })?.type ?? null;
  assert.equal(drawn("Solve T(n)=2T(n/2)+n."), "recursion_tree");
  assert.equal(drawn("Solve T(n) = 2T(n/2) + O(n), then compare."), "recursion_tree");
  for (const text of ["What does T(n) = T(n-1) + n solve to?", r`Solve \(T(n) = 2T(n/2) + \Theta(n)\)`, "T(n) = T(n/2) + 1"]) assert.equal(drawn(text), "recursion_tree", text);
  for (const work of ["n log n", "O(n log n)", "O(n) * log n", "n^3", "n - 1", "n·log n", "n^2.5", "n!", "1.5", "n⁴", "nⁿ", r`n \ln n`, "n (log n)", "n x", "n mod 2"]) assert.notEqual(drawn(`Solve T(n)=2T(n/2)+${work} by hand.`), "recursion_tree", work);
});

test("a drawing's label is never cut inside a character", () => {
  const { figure } = drawVisual(parseVisual({ type: "array", values: ["12345😀", "9"] })!);
  assert.doesNotThrow(() => encodeURIComponent(figure!));
});

test("a power keeps its whole exponent, whichever delimiters were used", () => {
  assert.equal(normalizeMath("It holds $2^31$ bytes."), r`It holds \(2^{31}\) bytes.`);
  assert.equal(normalizeMath("So $x^-1.5$ falls."), r`So \(x^{-1.5}\) falls.`);
  assert.equal(normalizeMath(r`So \(e^-x + a_12\) and \(x^2 + 2^{10}\).`), r`So \(e^{-x} + a_{12}\) and \(x^2 + 2^{10}\).`);
});

test("a command with arguments in an exponent keeps them", () => {
  for (const text of [r`\(e^-\frac{x}{2}\)`, r`\(e^-\sqrt{x}\)`, r`\(e^-\mathbf{w}\)`]) assert.equal(normalizeMath(text), text);
  assert.equal(normalizeMath(r`\(e^-\lambda t + x^-\infty\)`), r`\(e^{-\lambda} t + x^{-\infty}\)`);
});

test("a LaTeX comment does not hide what follows it", () => {
  assert.equal(normalizeMath("So \\(a + % first\nb\\) holds."), r`So \(a + b\) holds.`);
});

test("the options read the same with and without the reference", () => {
  const q = { prompt: "Which is half?", options: ["x / 2", "x / 3", "x", "2"] };
  assert.deepEqual(showQuestion({ ...q, reference: "Use x²." }).options, showQuestion(q).options);
});

/** Commands that SwiftMath 1.7.3 can set without help. iPhone apps up to build 5 pass it LaTeX as it comes. */
const SWIFTMATH = new Set(("frac sqrt sum prod int log lg ln exp sin cos tan tanh sinh cosh det min max dim sup inf lim Pr mathbb mathrm text ldots cdots infty nabla partial forall exists emptyset ell " +
  "le ge ne approx times cdot to pm in notin subset subseteq supseteq cup cap propto equiv ll gg circ odot otimes oplus mapsto perp sim " + Object.values(GREEK).join(" ")).split(" "));
test("the server only writes commands that iPhone apps already installed can set", () => {
  const written = [
    "(v₁, v₂, …, vₙ) in ℝⁿ", "softmax(z_i) = e^{z_i}", "1 + 2 + … + n = n²", "x_t ∈ ℝ^d, W ⊙ M ≠ 0", "∇L(θ_t) ≈ ∑ x_i · y_i", r`\(x ≤ y, α → β, v₁…vₙ, ‖v‖\)`, r`\(\operatorname{rank} A \le \dots\)`,
    ...Object.keys(GREEK).map((c) => `\\(${c}_{t+1} = ${c}_t − 1\\)`),
  ].map(normalizeMath);
  for (const text of written) {
    const math = [...text.matchAll(/\\\(([\s\S]+?)\\\)/g)].map((m) => m[1]!).join(" ");
    assert.ok(math, text);
    assert.match(math, /^[\x00-\x7f]*$/, text);
    for (const [, name] of math.matchAll(/\\([A-Za-z]+)/g)) assert.ok(SWIFTMATH.has(name!), `\\${name} in ${text}`);
  }
  assert.equal(normalizeMath("(v₁, v₂, …, vₙ)"), r`\((v_1, v_2, \ldots, v_n)\)`);
  assert.equal(normalizeMath(r`\(x ≤ y\)`), r`\(x \le y\)`);
});

test("code without backticks, and a pattern's own backslashes, are left alone", () => {
  for (const text of [
    "In C, what does int x = a^b; do?", "if (x_i > 0) return x_i;", "What does SELECT a_b FROM t WHERE x_1 = 2 return?", "for (i = 0; i < n^2; i++) { a[i] = x_i; }",
    r`In Java the pattern "\\(a\\)" is a regex for (a).`,
  ]) assert.equal(normalizeMath(text), text);
  for (const text of ["A double loop (i, j < n) costs Θ(n²) steps.", "A long prefix costs O(n^2)."]) assert.notEqual(normalizeMath(text), text);
  assert.equal(normalizeMath("If x_i > 0, return to T(n) = O(n^2); otherwise stop."), r`If \(x_i > 0\), return to \(T(n) = O(n^2)\); otherwise stop.`);
});

test("a root covers all of what follows it", () => {
  assert.equal(normalizeMath("The value √−1 is imaginary."), r`The value \(\sqrt{-1}\) is imaginary.`);
  assert.equal(normalizeMath(r`\(√2 + \sqrt12 + \sqrt(n+1) + \sqrt{3} + \sqrt[3]{8}\)`), r`\(\sqrt{2} + \sqrt{12} + \sqrt{n+1} + \sqrt{3} + \sqrt[3]{8}\)`);
});

test("a root covers nested brackets", () => {
  assert.equal(normalizeMath(r`\(√(1+(x+1)) + \sqrt(a + \sqrt(b))\)`), r`\(\sqrt{1+(x+1)} + \sqrt{a + \sqrt{b}}\)`);
});

test("an unclosed bracket under a root doesn't take the formula's own delimiter", () => {
  for (const text of [r`\(\sqrt(a + b\)`, r`\(\sqrt(f(x)\)`]) assert.equal(normalizeMath(text), text);
});

test("a cost or a variable is still math in a prompt that names a language", () => {
  for (const text of ["What does O(n^2) mean for this Python loop?", "With C = 2^3, what is C?"]) assert.match(normalizeMath(text), /\\\([^)]*\^/);
});

test("^ stays as typed where it is a language's XOR", () => {
  for (const text of ["In Python, what is 2^3?", "What does a^b give in C?", "In Python, what is 2^-3?", "In Python, what is 2^~3?", "In Python, what does x ^= 3 do to x?", "In Python, what is a[0]^b[0]?", "Python: What does 2^3 evaluate to?", "Using Python, evaluate 2^3.", "What does Python print for 2^3?", "C: what is a^b?", "Using Go, evaluate 2^3.", "What does this Java expression give: (a+1)^2?", "The bitwise XOR of x and y is x^y."]) assert.equal(normalizeMath(text), text);
  assert.deepEqual(normalizeQuestion({ prompt: "What is 2^3 in Python?", options: ["2^3 is 8", "1"] }).options, ["2^3 is 8", "1"]);
});

test("literal text inside a formula stays literal", () => {
  assert.equal(normalizeMath(r`\(\verb|x^23|\)`), r`\(\verb|x^23|\)`);
});

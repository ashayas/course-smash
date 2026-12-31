// Math questions of every kind the audit found, for tests, the demo course and the before-and-after gallery.
//
// `raw` is the text as a model wrote it. `clean` is how it should be stored: LaTeX inside \( \) or \[ \].
// Where there is no `raw`, the text was already right. `answer` is the index of the right option.
// `visual` is data for a drawing in the question; `explains` names the drawing expected with the verdict.
const r = String.raw;

const NORM_PROMPT = r`Which expression correctly gives the Euclidean norm of a vector \(v = (v_1, v_2, \ldots, v_n)\) in \(\mathbb{R}^n\)?`;
const NORM_OPTIONS = [r`\|v\| = \sqrt{v_1 + v_2 + \cdots + v_n}`, r`\|v\| = \sqrt{v_1^2 + v_2^2 + \cdots + v_n^2}`, r`\|v\| = \max\{|v_1|, |v_2|, \ldots, |v_n|\}`, r`\|v\| = |v_1| + |v_2| + \cdots + |v_n|`];

export const SAMPLES = [
  // The question from the learner's screenshot, as it was stored: an agent-written follow-up whose options are bare LaTeX.
  {
    id: "norm-bare", type: "whole options in LaTeX with no delimiters", concept: "euclidean norm", answer: 1,
    raw: {
      prompt: "Which expression correctly gives the Euclidean norm of a vector v = (v₁, v₂, ..., vₙ) in ℝⁿ?",
      options: NORM_OPTIONS.map((option) => option.replace(/\\[lc]dots/g, '\\dots')),
      reference: r`The Euclidean norm is \|v\| = \sqrt{v_1^2 + v_2^2 + \dots + v_n^2}, the square root of the sum of the squared components.`,
    },
    clean: {
      prompt: NORM_PROMPT,
      options: NORM_OPTIONS.map((option) => `\\(${option}\\)`),
      reference: r`The Euclidean norm is \(\|v\| = \sqrt{v_1^2 + v_2^2 + \cdots + v_n^2}\), the square root of the sum of the squared components.`,
    },
  },
  {
    id: "tight-bound", type: "asymptotic notation in options", concept: "tight bounds", answer: 2,
    raw: {
      prompt: "An algorithm runs in O(n^2) time and also in Ω(n) time. Which of the following could be its tight bound?",
      options: ["Θ(n^3)", "Θ(n log n)", "Θ(n^2)", "Θ(n)"],
      reference: "Because the algorithm is bounded above by n^2 and below by n, the only asymptotically tight bound that satisfies both is Θ(n^2).",
    },
    clean: {
      prompt: r`An algorithm runs in \(O(n^2)\) time and also in \(\Omega(n)\) time. Which of the following could be its tight bound?`,
      options: [r`\(\Theta(n^3)\)`, r`\(\Theta(n \log n)\)`, r`\(\Theta(n^2)\)`, r`\(\Theta(n)\)`],
      reference: r`Because the algorithm is bounded above by \(n^2\) and below by \(n\), the only asymptotically tight bound that satisfies both is \(\Theta(n^2)\).`,
    },
    explains: "growth",
  },
  {
    id: "binary-search", type: "asymptotic notation in options", concept: "binary search", answer: 0,
    raw: {
      prompt: "What is the average‑case time complexity of binary search on a sorted array of size n?",
      options: ["O(log n)", "O(1)", "O(n log n)", "O(n)"],
      reference: "Each comparison halves the range that is left, so about log2(n) comparisons are needed: O(log n).",
    },
    clean: {
      prompt: r`What is the average‑case time complexity of binary search on a sorted array of size \(n\)?`,
      options: [r`\(O(\log n)\)`, r`\(O(1)\)`, r`\(O(n \log n)\)`, r`\(O(n)\)`],
      reference: r`Each comparison halves the range that is left, so about \(\log_2(n)\) comparisons are needed: \(O(\log n)\).`,
    },
    explains: "growth",
  },
  {
    id: "quicksort-recurrence", type: "recurrence", concept: "recurrences", answer: 0,
    raw: {
      prompt: "Which recurrence correctly models the worst‑case running time of quicksort on an array of size n?",
      options: ["T(n)=T(n-1)+n", "T(n)=2T(n-1)+1", "T(n)=2T(n/2)+n", "T(n)=T(n/2)+n"],
      reference: "In the worst case quicksort always picks the smallest (or largest) element as pivot, leading to the recurrence T(n)=T(n-1)+n, which solves to O(n^2).",
    },
    clean: {
      prompt: r`Which recurrence correctly models the worst‑case running time of quicksort on an array of size \(n\)?`,
      options: [r`\(T(n)=T(n-1)+n\)`, r`\(T(n)=2T(n-1)+1\)`, r`\(T(n)=2T(n/2)+n\)`, r`\(T(n)=T(n/2)+n\)`],
      reference: r`In the worst case quicksort always picks the smallest (or largest) element as pivot, leading to the recurrence \(T(n)=T(n-1)+n\), which solves to \(O(n^2)\).`,
    },
    explains: "recursion_tree",
  },
  {
    id: "merge-sort", type: "recurrence", concept: "divide and conquer", answer: 1,
    raw: {
      prompt: "Merge sort splits the array in half, sorts each half, and merges in linear time: T(n) = 2T(n/2) + n. What does this recurrence solve to?",
      options: ["Θ(n)", "Θ(n log n)", "Θ(n^2)", "Θ(log n)"],
      reference: "The recursion tree has log n levels and each level does n work in total, so the answer is Θ(n log n).",
    },
    clean: {
      prompt: r`Merge sort splits the array in half, sorts each half, and merges in linear time: \(T(n) = 2T(n/2) + n\). What does this recurrence solve to?`,
      options: [r`\(\Theta(n)\)`, r`\(\Theta(n \log n)\)`, r`\(\Theta(n^2)\)`, r`\(\Theta(\log n)\)`],
      reference: r`The recursion tree has \(\log n\) levels and each level does \(n\) work in total, so the answer is \(\Theta(n \log n)\).`,
    },
    explains: "recursion_tree",
  },
  {
    id: "growth-order", type: "complexity comparison", concept: "growth rates", answer: 3,
    raw: {
      prompt: "Which function grows fastest as n becomes large?",
      options: ["n^3", "n log n", "100n^2", "2^n"],
      reference: "An exponential such as 2^n eventually outgrows every polynomial, including n^3 and 100n^2.",
    },
    clean: {
      prompt: r`Which function grows fastest as \(n\) becomes large?`,
      options: [r`\(n^3\)`, r`\(n \log n\)`, r`\(100n^2\)`, r`\(2^n\)`],
      reference: r`An exponential such as \(2^n\) eventually outgrows every polynomial, including \(n^3\) and \(100n^2\).`,
    },
    explains: "growth",
  },
  {
    id: "sqrt-loop", type: "asymptotic notation with a root and a factorial", concept: "loop analysis", answer: 1,
    raw: {
      prompt: "A loop runs while i*i <= n, with i increasing by 1 each time. How many iterations does it make?",
      options: ["O(log n)", "O(sqrt(n))", "O(n)", "O(n!)"],
      reference: "The loop stops once i exceeds the square root of n, so it runs O(sqrt(n)) times.",
    },
    clean: {
      prompt: r`A loop runs while i*i <= n, with i increasing by 1 each time. How many iterations does it make?`,
      options: [r`\(O(\log n)\)`, r`\(O(\sqrt{n})\)`, r`\(O(n)\)`, r`\(O(n!)\)`],
      reference: r`The loop stops once i exceeds the square root of \(n\), so it runs \(O(\sqrt{n})\) times.`,
    },
    explains: "growth",
  },
  {
    id: "basis", type: "LaTeX with no delimiters", concept: "basis", answer: 0,
    raw: {
      prompt: "Which of the following sets of vectors forms a basis for ℝ²?",
      options: [r`\{(1,0), (0,1)\}`, r`\{(2,4), (1,2)\}`, r`\{(5,5), (-5,-5)\}`, r`\{(3,0), (0,0)\}`],
      reference: "Two vectors form a basis for ℝ² when neither is a multiple of the other. Only (1,0) and (0,1) are independent.",
    },
    clean: {
      prompt: r`Which of the following sets of vectors forms a basis for \(\mathbb{R}^2\)?`,
      options: [r`\(\{(1,0), (0,1)\}\)`, r`\(\{(2,4), (1,2)\}\)`, r`\(\{(5,5), (-5,-5)\}\)`, r`\(\{(3,0), (0,0)\}\)`],
      reference: r`Two vectors form a basis for \(\mathbb{R}^2\) when neither is a multiple of the other. Only (1,0) and (0,1) are independent.`,
    },
  },
  {
    id: "norm", type: "Unicode subscripts next to LaTeX", concept: "norms", answer: 1,
    raw: {
      prompt: "Which expression correctly gives the Euclidean norm of a vector v = (v₁, v₂, …, vₙ) in ℝⁿ?",
      options: [r`\(\|v\| = \sqrt{v_1 + v_2 + \dots + v_n}\)`, r`\(\|v\| = \sqrt{v_1^2 + v_2^2 + \dots + v_n^2}\)`, r`\(\|v\| = \max\{|v_1|, |v_2|, \dots, |v_n|\}\)`, r`\(\|v\| = |v_1| + |v_2| + \dots + |v_n|\)`],
      reference: "The Euclidean norm is the square root of the sum of the squared components.",
    },
    clean: {
      prompt: r`Which expression correctly gives the Euclidean norm of a vector \(v = (v_1, v_2, \ldots, v_n)\) in \(\mathbb{R}^n\)?`,
      options: [r`\(\|v\| = \sqrt{v_1 + v_2 + \cdots + v_n}\)`, r`\(\|v\| = \sqrt{v_1^2 + v_2^2 + \cdots + v_n^2}\)`, r`\(\|v\| = \max\{|v_1|, |v_2|, \ldots, |v_n|\}\)`, r`\(\|v\| = |v_1| + |v_2| + \cdots + |v_n|\)`],
      reference: "The Euclidean norm is the square root of the sum of the squared components.",
    },
  },
  {
    id: "circle", type: "dollar signs as delimiters", concept: "equations", answer: 2,
    raw: {
      prompt: "A circle is described by $x^2 + y^2 = r^2$. A ticket to see it costs $5. What is the circle's area?",
      options: [r`$2\pi r$`, r`$\pi r$`, r`$\pi r^2$`, r`$r^2$`],
      reference: r`The area of a circle of radius r is $\pi r^2$; $2\pi r$ is its circumference.`,
    },
    clean: {
      prompt: r`A circle is described by \(x^2 + y^2 = r^2\). A ticket to see it costs $5. What is the circle's area?`,
      options: [r`\(2\pi r\)`, r`\(\pi r\)`, r`\(\pi r^2\)`, r`\(r^2\)`],
      reference: r`The area of a circle of radius \(r\) is \(\pi r^2\); \(2\pi r\) is its circumference.`,
    },
  },
  {
    id: "powers", type: "powers in plain text", concept: "units", answer: 0,
    raw: {
      prompt: "A key-value cache holds 2^31 bytes. With G meaning 10^9 bytes and Gi meaning 2^30 bytes, how large is it?",
      options: ["2 Gi, a little over 2.1 G", "2 G exactly", "1 Gi", "31 Gi"],
      reference: "2^31 / 2^30 = 2, so it is 2 Gi. In decimal units that is about 2.15 x 10^9 bytes. A speed-up of (1 - 0.8^5) / 0.2 is a different formula.",
    },
    clean: {
      prompt: r`A key-value cache holds \(2^{31}\) bytes. With G meaning \(10^9\) bytes and Gi meaning \(2^{30}\) bytes, how large is it?`,
      options: ["2 Gi, a little over 2.1 G", "2 G exactly", "1 Gi", "31 Gi"],
      reference: r`\(2^{31} / 2^{30} = 2\), so it is 2 Gi. In decimal units that is about \(2.15 \times 10^9\) bytes. A speed-up of \((1 - 0.8^5) / 0.2\) is a different formula.`,
    },
  },
  {
    id: "subscripts", type: "subscripts and Greek letters in plain text", concept: "attention scaling", answer: 1,
    raw: {
      prompt: "Scaled dot-product attention divides the scores by the square root of d_k. With unit-variance components, what is the variance of a raw dot product?",
      options: ["About 1", "About d_k", "About d_k^2", "About 1/d_k"],
      reference: "Each of the d_k terms adds variance 1, so the sum has variance about d_k. Raising α to 0.9 or setting top_p = 0.9 has nothing to do with it.",
    },
    clean: {
      prompt: r`Scaled dot-product attention divides the scores by the square root of \(d_k\). With unit-variance components, what is the variance of a raw dot product?`,
      options: ["About 1", r`About \(d_k\)`, r`About \(d_k^2\)`, r`About \(1/d_k\)`],
      reference: r`Each of the \(d_k\) terms adds variance 1, so the sum has variance about \(d_k\). Raising \(\alpha\) to 0.9 or setting top_p = 0.9 has nothing to do with it.`,
    },
  },
  {
    id: "code-stays", type: "code and prices that must not change", concept: "sampling parameters", answer: 0,
    clean: {
      prompt: "A request sets max_tokens to 256 and top_p = 0.9, and the script computes 2 ** 10 retries. Input costs $3 per million tokens and output $15. With `n_ctx` at 4096, which setting caps the length of the reply?",
      options: ["max_tokens", "top_p", "n_ctx", "a[i] = a[i-1] + 1"],
      reference: "max_tokens caps the reply. A 10 kΩ resistor, a 5 μs delay and user_id are here to prove that units and identifiers are left alone.",
    },
  },
  {
    id: "sum", type: "summation and fraction", concept: "arithmetic series", answer: 1,
    clean: {
      prompt: r`A nested loop does \(1 + 2 + \cdots + n\) steps. Which closed form equals \( \sum_{i=1}^{n} i \)?`,
      options: [r`\( n^2 \)`, r`\( \frac{n(n+1)}{2} \)`, r`\( \frac{n(n-1)}{2} \)`, r`\( 2^n - 1 \)`],
      reference: r`Pairing the first and last terms gives \( \sum_{i=1}^{n} i = \frac{n(n+1)}{2} \), which is \(\Theta(n^2)\).`,
    },
  },
  {
    id: "matrix", type: "matrix", concept: "matrix multiplication", answer: 2,
    clean: {
      prompt: r`What is the product \[ \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix} \begin{pmatrix} 0 & 1 \\ 1 & 0 \end{pmatrix} \]`,
      options: [r`\( \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix} \)`, r`\( \begin{pmatrix} 3 & 4 \\ 1 & 2 \end{pmatrix} \)`, r`\( \begin{pmatrix} 2 & 1 \\ 4 & 3 \end{pmatrix} \)`, r`\( \begin{pmatrix} 4 & 3 \\ 2 & 1 \end{pmatrix} \)`],
      reference: r`Multiplying on the right by \( \begin{pmatrix} 0 & 1 \\ 1 & 0 \end{pmatrix} \) swaps the two columns.`,
    },
  },
  {
    id: "long-formula", type: "a formula too long for one phone line", concept: "KV cache size", answer: 1,
    clean: {
      prompt: r`A model has 32 layers, 32 key-value heads of dimension 128, and stores 16-bit values. Using \( \text{bytes} = 2 \times L \times n_{kv} \times d_{head} \times \text{bytes per value} \times T \), how much memory does a 4,096-token context need?`,
      options: ["1 GiB", "2 GiB", "4 GiB", "512 MiB"],
      reference: r`\[ 2 \times 32 \times 32 \times 128 \times 2 \times 4096 = 2^{31} \text{ bytes} = 2 \text{ GiB} \] The tempting 1 GiB answer forgets the factor of 2 for keys and values.`,
    },
  },
  {
    id: "cases", type: "a multi-line display formula", concept: "piecewise functions", answer: 0,
    clean: {
      prompt: r`ReLU is defined as \[ f(x) = \begin{cases} x & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases} \] What is \( f(-3) + f(2) \)?`,
      options: [r`\(2\)`, r`\(-1\)`, r`\(5\)`, r`\(0\)`],
      reference: r`\( f(-3) = 0 \) and \( f(2) = 2 \), so the sum is 2.`,
    },
  },
  {
    id: "kappa", type: "an option that mixes words and a formula", concept: "agreement statistics", answer: 0,
    clean: {
      prompt: "Two graders label the same 200 answers. Which statistic corrects their raw agreement for chance?",
      options: [r`Cohen's kappa, \( \kappa = \frac{p_o - p_e}{1 - p_e} \), which discounts the agreement expected by chance`, r`Raw accuracy, \( \frac{\text{agreed}}{200} \), which counts matching labels`, r`The F1 score, \( \frac{2PR}{P + R} \), which balances precision and recall`, r`The variance, \( \sigma^2 \), of each grader's labels`],
      reference: r`Kappa subtracts the agreement expected by chance, \( p_e \), from the observed agreement, \( p_o \).`,
    },
  },
  {
    id: "array", type: "an array picture", concept: "two pointers", answer: 2,
    clean: {
      prompt: "The array below is sorted. Two pointers start at the ends and move inward looking for a pair that sums to 10. Which pair do they find first?",
      options: ["1 and 9", "2 and 8", "3 and 7", "4 and 6"],
      reference: "1 + 11 is too big, so the right pointer moves to 7. 1 + 7 is too small, so the left pointer moves on, and 3 + 7 = 10 is the first match.",
    },
    visual: { type: "array", values: [1, 3, 4, 6, 7, 11], pointers: [{ index: 0, label: "left" }, { index: 5, label: "right" }] },
  },
  {
    id: "bst", type: "a tree picture", concept: "binary search trees", answer: 1,
    clean: {
      prompt: "In the binary search tree below, which node is visited last by an in-order traversal?",
      options: ["8", "14", "10", "1"],
      reference: "An in-order traversal of a binary search tree visits the keys in increasing order, so the largest key, 14, comes last.",
    },
    visual: { type: "tree", nodes: [8, 3, 10, 1, 6, null, 14], highlight: [8] },
  },
  {
    id: "table", type: "a small table", concept: "hash tables", answer: 0,
    clean: {
      prompt: "The table shows three ways to store 1,000 keys. Which one gives the fastest lookups on average?",
      options: ["The hash table", "The sorted array", "The linked list", "They are the same"],
      reference: r`A hash table finds a key in \(O(1)\) on average, against \(O(\log n)\) for binary search and \(O(n)\) for a scan.`,
    },
    visual: { type: "table", columns: ["Structure", "Lookup", "Insert"], rows: [["Sorted array", "O(log n)", "O(n)"], ["Linked list", "O(n)", "O(1)"], ["Hash table", "O(1)", "O(1)"]] },
    explains: "growth",
  },
  {
    id: "short-bigo", type: "a short answer with math in the reference", kind: "short", concept: "upper and lower bounds",
    raw: {
      prompt: "Explain the difference between big‑O and big‑Omega notation in terms of algorithm performance bounds.",
      reference: "Big-O gives an upper bound: f(n) = O(g(n)) means f grows no faster than g. Big-Omega gives a lower bound: f(n) = Ω(g(n)) means f grows at least as fast as g. When both hold, f(n) = Θ(g(n)).",
    },
    clean: {
      prompt: "Explain the difference between big‑O and big‑Omega notation in terms of algorithm performance bounds.",
      reference: r`Big-O gives an upper bound: \(f(n) = O(g(n))\) means \(f\) grows no faster than \(g\). Big-Omega gives a lower bound: \(f(n) = \Omega(g(n))\) means \(f\) grows at least as fast as \(g\). When both hold, \(f(n) = \Theta(g(n))\).`,
    },
  },
  {
    id: "log-base", type: "Unicode subscripts and superscripts", concept: "logarithms", answer: 3,
    raw: {
      prompt: "A balanced binary tree holds 2ⁿ − 1 keys. How tall is it, and how does that compare with log₂ n for a tree of n keys?",
      options: ["n², because every level doubles", "2n levels", "n − 1 levels", "n levels"],
      reference: "A full tree with 2ⁿ − 1 keys has n levels, so a tree of n keys has about log₂ n levels. x² and x³ grow much faster.",
    },
    clean: {
      prompt: r`A balanced binary tree holds \(2^n - 1\) keys. How tall is it, and how does that compare with \(\log_2 n\) for a tree of \(n\) keys?`,
      options: [r`\(n^2\), because every level doubles`, r`\(2n\) levels`, r`\(n - 1\) levels`, r`\(n\) levels`],
      reference: r`A full tree with \(2^n - 1\) keys has \(n\) levels, so a tree of \(n\) keys has about \(\log_2 n\) levels. \(x^2\) and \(x^3\) grow much faster.`,
    },
  },
];

import XCTest
@testable import CourseSmash

/// Formulas in model text: the shims for commands SwiftMath lacks, where a long formula is cut, the plain form
/// shown when one can't be typeset, and what VoiceOver reads. Nothing here needs a server.
@MainActor
final class MathTests: XCTestCase {
    /// Every formula in scripts/math/samples.mjs, as stored. All of these must typeset.
    private let samples: [String] = [
        #"O(n^2)"#,
        #"\Omega(n)"#,
        #"\Theta(n^3)"#,
        #"\Theta(n \log n)"#,
        #"\Theta(n^2)"#,
        #"\Theta(n)"#,
        #"n^2"#,
        #"n"#,
        #"O(\log n)"#,
        #"O(1)"#,
        #"O(n \log n)"#,
        #"O(n)"#,
        #"\log_2(n)"#,
        #"T(n)=T(n-1)+n"#,
        #"T(n)=2T(n-1)+1"#,
        #"T(n)=2T(n/2)+n"#,
        #"T(n)=T(n/2)+n"#,
        #"T(n) = 2T(n/2) + n"#,
        #"\Theta(\log n)"#,
        #"\log n"#,
        #"n^3"#,
        #"n \log n"#,
        #"100n^2"#,
        #"2^n"#,
        #"O(\sqrt{n})"#,
        #"O(n!)"#,
        #"\mathbb{R}^2"#,
        #"\{(1,0), (0,1)\}"#,
        #"\{(2,4), (1,2)\}"#,
        #"\{(5,5), (-5,-5)\}"#,
        #"\{(3,0), (0,0)\}"#,
        #"v = (v_1, v_2, \dots, v_n)"#,
        #"\mathbb{R}^n"#,
        #"\|v\| = \sqrt{v_1 + v_2 + \dots + v_n}"#,
        #"\|v\| = \sqrt{v_1^2 + v_2^2 + \dots + v_n^2}"#,
        #"\|v\| = \max\{|v_1|, |v_2|, \dots, |v_n|\}"#,
        #"\|v\| = |v_1| + |v_2| + \dots + |v_n|"#,
        #"x^2 + y^2 = r^2"#,
        #"2\pi r"#,
        #"\pi r"#,
        #"\pi r^2"#,
        #"r^2"#,
        #"r"#,
        #"2^{31}"#,
        #"10^9"#,
        #"2^{30}"#,
        #"2^{31} / 2^{30} = 2"#,
        #"2.15 \times 10^9"#,
        #"(1 - 0.8^5) / 0.2"#,
        #"d_k"#,
        #"d_k^2"#,
        #"1/d_k"#,
        #"\alpha"#,
        #"1 + 2 + \dots + n"#,
        #"\sum_{i=1}^{n} i"#,
        #"\frac{n(n+1)}{2}"#,
        #"\frac{n(n-1)}{2}"#,
        #"2^n - 1"#,
        #"\sum_{i=1}^{n} i = \frac{n(n+1)}{2}"#,
        #"\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix} \begin{pmatrix} 0 & 1 \\ 1 & 0 \end{pmatrix}"#,
        #"\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}"#,
        #"\begin{pmatrix} 3 & 4 \\ 1 & 2 \end{pmatrix}"#,
        #"\begin{pmatrix} 2 & 1 \\ 4 & 3 \end{pmatrix}"#,
        #"\begin{pmatrix} 4 & 3 \\ 2 & 1 \end{pmatrix}"#,
        #"\begin{pmatrix} 0 & 1 \\ 1 & 0 \end{pmatrix}"#,
        #"\text{bytes} = 2 \times L \times n_{kv} \times d_{head} \times \text{bytes per value} \times T"#,
        #"2 \times 32 \times 32 \times 128 \times 2 \times 4096 = 2^{31} \text{ bytes} = 2 \text{ GiB}"#,
        #"f(x) = \begin{cases} x & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases}"#,
        #"f(-3) + f(2)"#,
        #"2"#,
        #"-1"#,
        #"5"#,
        #"0"#,
        #"f(-3) = 0"#,
        #"f(2) = 2"#,
        #"\kappa = \frac{p_o - p_e}{1 - p_e}"#,
        #"\frac{\text{agreed}}{200}"#,
        #"\frac{2PR}{P + R}"#,
        #"\sigma^2"#,
        #"p_e"#,
        #"p_o"#,
        #"f(n) = O(g(n))"#,
        #"f"#,
        #"g"#,
        #"f(n) = \Omega(g(n))"#,
        #"f(n) = \Theta(g(n))"#,
        #"\log_2 n"#,
        #"2n"#,
        #"n - 1"#,
        #"x^2"#,
        #"x^3"#,
    ]

    /// The commands and environments the library uses most, and the ones SwiftMath 1.7.3 has no name for.
    /// All of these must typeset too, some through a shim.
    private let library: [String] = [
        #"2 \times 3 \approx 6"#, #"\text{bytes per value}"#, #"\frac{a}{b} \cdot \sigma"#, #"\sum_{i=1}^{n} \alpha_i"#, #"\sqrt{\lambda}"#,
        #"\lceil x \rceil + \lfloor y \rfloor"#, #"\Delta \theta"#, #"\mathrm{softmax}(z)"#, #"\max(\rho, \beta)"#, #"\log \pi"#, #"\min_i x_i \le 1"#,
        #"W^\top \mu"#, #"\ell \omega \ge \tau"#, #"\bar{x} \in \mathbb{R}"#, #"1, 2, \dots, n"#, #"1 + 2 + \dots + n"#, #"\Theta(n) \Omega(n) \kappa"#,
        #"\lVert x \rVert_2"#, #"\left\lVert x \right\rVert"#, #"\lvert x \rvert"#, #"\tfrac{1}{2} + \dfrac{a}{b}"#, #"\tbinom{n}{k}"#,
        #"\operatorname{softmax}(z)_i = \frac{e^{z_i}}{\sum_j e^{z_j}}"#, #"\operatorname*{argmax}_x f(x)"#, #"\argmax_x f(x)"#,
        #"\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}"#, #"\begin{bmatrix} a & b \\ c & d \end{bmatrix}"#,
        #"\begin{cases} x & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases}"#, #"\begin{cases} a \\ b \end{cases}"#,
        #"\begin{aligned} a &= b + c \\ &= d \end{aligned}"#, #"\begin{align} a &= b \end{align}"#, #"\begin{align*} a &= b \\ c &= d \end{align*}"#,
        #"\begin{array}{cc} 1 & 2 \\ 3 & 4 \end{array}"#, #"\begin{equation} a = b \end{equation}"#, #"\begin{gathered} a \\ b \end{gathered}"#,
        #"\begin{smallmatrix} a & b \end{smallmatrix}"#, #"a \implies b"#, #"\boldsymbol{x} + \mathscr{L} + \mathds{1}"#, #"a \: b"#,
        #"a \bmod n"#, #"a \equiv b \pmod{n}"#, #"\stackrel{\text{def}}{=}"#, #"\overset{a}{=} \underset{x}{\max}"#, #"\underbrace{a+b}_{c}"#,
        #"\big( x \big) \Bigl[ y \Bigr]"#, #"\varnothing"#, #"a \not= b"#, #"a \not\in B"#, #"\cancel{x} + \boxed{y}"#, #"a \hspace{1em} b"#,
        #"\lbrack x \rbrack"#, #"p(a \middle| b)"#, #"a \geqslant b \leqslant c"#, #"a \coloneqq b"#,
        #"\xrightarrow{f}"#, #"\operatorname{Var}(X)"#, #"\mbox{if } x \emph{then} \textsc{y}"#, #"\mathrel{:=}"#, #"x \mathbin{\%} y"#,
        #"\hat{y} = \sigma(W^\top x + b)"#, #"\lim_{n \to \infty} \frac{1}{n} = 0"#, #"x \in [0, 1)"#, #"\text{top\_p} = 0.9"#, #"50\%"#,
    ]

    /// Formulas SwiftMath refuses even after the shims. These must fall back to plain text.
    private let broken: [String] = [
        #"\undefinedcommand{x} + 1"#, #"\frac{a}{"#, #"\text{a & b}"#, #"a \& b"#, #"\substack{a \\ b}"#, #"\begin{tikzpicture} x \end{tikzpicture}"#,
        #"\Theta(n^2) \unknown"#, #"\"#, #"\left( x"#, #"a \lesssim b \gtrsim c"#, #"a \triangleq c"#,
    ]

    // MARK: Typesetting and the fallback

    func testSampleAndLibraryFormulasTypeset() {
        for tex in samples + library {
            for display in [false, true] {
                XCTAssertNotNil(MathRenderer.shared.formula(tex: tex, display: display, size: 19), "Not typeset: \(tex), prepared as \(MathTeX.prepare(tex))")
            }
        }
    }

    func testEveryFormulaTypesetsOrFallsBackToTextWithoutBackslashes() {
        for tex in samples + library + broken {
            let plain = MathTeX.plain(tex), spoken = MathTeX.spoken(tex)
            XCTAssertFalse(plain.contains("\\"), "The plain form of \(tex) has a backslash: \(plain)")
            XCTAssertFalse(spoken.contains("\\"), "The spoken form of \(tex) has a backslash: \(spoken)")
            if MathRenderer.shared.formula(tex: tex, display: false, size: 19) == nil {
                XCTAssertFalse(plain.isEmpty && tex != #"\"#, "Nothing to show for \(tex)")
            }
        }
        for tex in broken {
            XCTAssertNil(MathRenderer.shared.formula(tex: tex, display: false, size: 19), "\(tex) typesets now, so move it out of the broken list")
        }
    }

    func testAFormulaThatCannotBeTypesetIsShownAsPlainText() {
        let blocks = RichText.blocks(of: #"Take \(\undefinedcommand{x} \le \Theta(n^2)\) steps."#, size: 19)
        guard blocks.count == 1, case let .line(parts) = blocks[0] else { return XCTFail("Expected one line") }
        let text = parts.map { part -> String in if case let .text(text) = part { return text } else { return "<formula>" } }.joined()
        XCTAssertEqual(text, "Take undefinedcommand x ≤ Θ(n²) steps.")
        guard case let .words(words)? = RichText.blocks(of: #"\[ \frac{a}{ \]"#, size: 19).first else { return XCTFail("Expected plain words") }
        XCTAssertFalse(words.contains("\\"))
    }

    func testNothingIsLeftOutWithoutAWord() {
        // SwiftMath skips characters it doesn't know and reports no error. Those formulas are shown as plain text.
        for (tex, plain) in [(#"a \lesssim b"#, "a ≲ b"), (#"A \nsubseteq B"#, "A ⊈ B"), (#"f \triangleq g"#, "f ≜ g"), (#"\varsigma"#, "ς"), ("a ☃ b", "a ☃ b")] {
            XCTAssertNil(MathRenderer.shared.formula(tex: tex, display: false, size: 19), tex)
            XCTAssertEqual(MathTeX.plain(tex), plain)
        }
        // Symbols typed as characters are set like their commands.
        XCTAssertEqual(MathTeX.prepare("x ≤ y"), #"x \le y"#)
        XCTAssertEqual(MathTeX.prepare("αx − β"), #"\alpha x - \beta"#)
        XCTAssertNotNil(MathRenderer.shared.formula(tex: "x ≤ α", display: false, size: 19))
    }

    // MARK: Shims

    func testShimsRewriteWhatSwiftMathLacks() {
        XCTAssertEqual(MathTeX.prepare(#"\lVert x \rVert"#), #"\| x \|"#)
        XCTAssertEqual(MathTeX.prepare(#"\tfrac{1}{2}"#), #"\frac{1}{2}"#)
        XCTAssertEqual(MathTeX.prepare(#"\dfrac12"#), #"\frac12"#)
        XCTAssertEqual(MathTeX.prepare(#"\operatorname{softmax}(z)"#), #"\mathrm{softmax}(z)"#)
        XCTAssertEqual(MathTeX.prepare(#"\operatorname*{argmax}_x"#), #"\mathrm{argmax}_x"#)
        XCTAssertEqual(MathTeX.prepare(#"\begin{array}{cc} 1 & 2 \end{array}"#), #"\begin{matrix} 1 & 2 \end{matrix}"#)
        XCTAssertEqual(MathTeX.prepare(#"\begin{equation} a = b \end{equation}"#), " a = b ")
        XCTAssertEqual(MathTeX.prepare(#"a \not= b"#), #"a \neq b"#)
        XCTAssertEqual(MathTeX.prepare(#"\boldsymbol x"#), #"\mathbf x"#)
        // Dots sit on the axis between operators and on the baseline in a list, as in print.
        XCTAssertEqual(MathTeX.prepare(#"1 + \dots + n"#), #"1 + \cdots + n"#)
        XCTAssertEqual(MathTeX.prepare(#"v_1, \dots, v_n"#), #"v_1, \ldots, v_n"#)
        // A cases row with no "&" gets its second column.
        XCTAssertEqual(MathTeX.prepare(#"\begin{cases} a \\ b & c \end{cases}"#), #"\begin{cases} a &\\ b & c \end{cases}"#)
    }

    func testFormulasSwiftMathAlreadyReadsAreLeftAlone() {
        for tex in samples { XCTAssertEqual(MathTeX.prepare(tex).replacingOccurrences(of: #"\cdots"#, with: #"\dots"#).replacingOccurrences(of: #"\ldots"#, with: #"\dots"#), tex) }
    }

    // MARK: Breaking a long formula

    func testALongFormulaIsCutBeforeTopLevelRelationsAndOperators() {
        XCTAssertEqual(MathTeX.pieces(#"\text{bytes} = 2 \times L \times n_{kv}"#), [#"\text{bytes}"#, "= 2", #"\times\> L"#, #"\times\> n_{kv}"#])
        XCTAssertEqual(MathTeX.pieces(#"a \approx b + c - d \cdot e"#), ["a", #"\approx b"#, #"+\> c"#, #"-\> d"#, #"\cdot\> e"#])
        // Never inside braces, a fraction, a root, \left…\right or an environment.
        XCTAssertEqual(MathTeX.pieces(#"\frac{a + b}{c - d}"#), [#"\frac{a + b}{c - d}"#])
        XCTAssertEqual(MathTeX.pieces(#"\|v\| = \sqrt{v_1^2 + v_2^2}"#), [#"\|v\|"#, #"= \sqrt{v_1^2 + v_2^2}"#])
        XCTAssertEqual(MathTeX.pieces(#"\left( a + b \right) = c"#), [#"\left( a + b \right)"#, "= c"])
        XCTAssertEqual(MathTeX.pieces(#"\begin{pmatrix} a + b & c \\ d & e \end{pmatrix}"#).count, 1)
        XCTAssertEqual(MathTeX.pieces(#"\begin{aligned} a &= b \\ &= c \end{aligned}"#).count, 1)
        // A sign is not an operator, and a script is not part of the line.
        XCTAssertEqual(MathTeX.pieces("x = -5"), ["x", "= -5"])
        XCTAssertEqual(MathTeX.pieces("-x + y"), ["-x", #"+\> y"#])
        XCTAssertEqual(MathTeX.pieces("2^-n + 1"), ["2^-n", #"+\> 1"#])
        XCTAssertEqual(MathTeX.pieces(#"x_{i+1} = x_i"#), ["x_{i+1}", "= x_i"])
        // Parentheses hold together until a piece is still too long, and then they may be cut too.
        XCTAssertEqual(MathTeX.pieces("T(n) = 2T(n/2 + 1) + n"), ["T(n)", "= 2T(n/2 + 1)", #"+\> n"#])
        XCTAssertEqual(MathTeX.pieces("= 2T(n/2 + 1)", keepParentheses: false), ["= 2T(n/2", #"+\> 1)"#])
        // An interval's brackets don't pair, so they aren't counted.
        XCTAssertEqual(MathTeX.pieces(#"x \in [0, 1) + y"#), ["x", #"\in [0, 1)"#, #"+\> y"#])
    }

    func testEveryPieceOfASampleTypesets() {
        for tex in samples + library {
            let prepared = MathTeX.prepare(tex)
            for piece in MathTeX.pieces(prepared) + MathTeX.pieces(prepared, keepParentheses: false) {
                XCTAssertNotNil(MathRenderer.shared.formula(tex: piece, display: false, size: 19), "A piece of \(tex) is not typeset: \(piece)")
            }
        }
    }

    // MARK: Blocks

    func testADisplayFormulaIsABlockOfItsOwn() {
        let blocks = RichText.blocks(of: #"ReLU is defined as \[ f(x) = \begin{cases} x & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases} \] What is \( f(-3) + f(2) \)?"#, size: 25)
        XCTAssertEqual(blocks.count, 3)
        guard blocks.count == 3, case let .line(before) = blocks[0], case .formula = blocks[1], case let .line(after) = blocks[2] else { return XCTFail("Expected text, a formula, text") }
        if case let .text(text)? = before.first { XCTAssertEqual(text, "ReLU is defined as") } else { XCTFail("No text before the formula") }
        if case let .text(text)? = after.first { XCTAssertEqual(text, "What is ") } else { XCTFail("No text after the formula") }
    }

    func testALongInlineFormulaIsCutSoTheLineCanWrap() {
        let source = #"Using \( \text{bytes} = 2 \times L \times n_{kv} \times d_{head} \times \text{bytes per value} \times T \), how much?"#
        guard case let .line(parts)? = RichText.blocks(of: source, size: 25).first else { return XCTFail("Expected a line") }
        let formulas = parts.compactMap { part -> MathRenderer.Formula? in if case let .math(formula) = part { return formula } else { return nil } }
        let gaps = parts.filter { if case .gap = $0 { return true } else { return false } }.count
        XCTAssertEqual(formulas.count, 7)
        XCTAssertEqual(gaps, 6)
        for formula in formulas { XCTAssertLessThanOrEqual(formula.size.width, RichText.narrowestLine) }
        // A short formula stays in one piece.
        guard case let .line(short)? = RichText.blocks(of: #"Solve \(T(n)=T(n-1)+n\)"#, size: 19).first else { return XCTFail("Expected a line") }
        XCTAssertEqual(short.count, 2)
    }

    func testAPieceTooWideForAnyLineBecomesABlock() {
        let source = #"So \( \sqrt{a_1^2 + a_2^2 + a_3^2 + a_4^2 + a_5^2 + a_6^2 + a_7^2 + a_8^2 + a_9^2} \) is the norm."#
        let blocks = RichText.blocks(of: source, size: 19)
        XCTAssertEqual(blocks.count, 3)
        if blocks.count == 3, case .formula = blocks[1] {} else { XCTFail("The long root did not get its own block") }
    }

    func testALongDisplayFormulaComesWithPiecesThatFit() {
        let long = #"\[ 2 \times 32 \times 32 \times 128 \times 2 \times 4096 = 2^{31} \text{ bytes} = 2 \text{ GiB} \]"#
        for source in [long, "The total is " + long] {
            guard case let .formula(whole, parts)? = RichText.blocks(of: source, size: 25).last else { return XCTFail("Expected a formula") }
            XCTAssertGreaterThan(whole.size.width, RichText.narrowestLine)
            XCTAssertGreaterThan(parts.count, 1)
            for part in parts { XCTAssertLessThanOrEqual(part.size.width, RichText.narrowestLine) }
        }
    }

    func testAnOptionThatIsOneFormulaIsABlock() {
        // The user's question: these four options used to show their LaTeX.
        for option in [#"\(\|v\| = \sqrt{v_1^2 + v_2^2 + \dots + v_n^2}\)"#, #"\(\|v\| = |v_1| + |v_2| + \dots + |v_n|\)"#, #"\(\frac{n(n+1)}{2}\)"#] {
            let blocks = RichText.blocks(of: option, size: 19)
            guard blocks.count == 1, case let .formula(_, parts) = blocks[0] else { return XCTFail("Expected one formula: \(option)") }
            XCTAssertFalse(parts.isEmpty)
        }
    }

    func testFormulasGrowWithTheTextSize() {
        let small = MathRenderer.shared.formula(tex: #"\Theta(n^2)"#, display: false, size: 19), large = MathRenderer.shared.formula(tex: #"\Theta(n^2)"#, display: false, size: 38)
        XCTAssertEqual((large?.size.width ?? 0) / (small?.size.width ?? 1), 2, accuracy: 0.1)
    }

    func testAnOptionThatIsOnlyAFormula() {
        XCTAssertTrue(RichText.isFormula(#"\(\Theta(n^2)\)"#))
        XCTAssertTrue(RichText.isFormula(#" \( \frac{n(n+1)}{2} \) "#))
        XCTAssertFalse(RichText.isFormula(#"About \(d_k\)"#))
        XCTAssertFalse(RichText.isFormula("max_tokens"))
    }

    // MARK: Plain and spoken forms

    func testPlainForm() {
        let expected: [(String, String)] = [
            (#"\Theta(n^2)"#, "Θ(n²)"), (#"O(n \log n)"#, "O(n log n)"), (#"\log_2(n)"#, "log₂(n)"), (#"2^{31}"#, "2³¹"), (#"d_k"#, "dₖ"), (#"d_{head}"#, "d_head"),
            (#"x \le 5"#, "x ≤ 5"), (#"\frac{n(n+1)}{2}"#, "n(n+1)/2"), (#"\kappa = \frac{p_o - p_e}{1 - p_e}"#, "κ = (pₒ − pₑ)/(1 − pₑ)"),
            (#"O(\sqrt{n})"#, "O(√n)"), (#"\sqrt{a + b}"#, "√(a + b)"), (#"\mathbb{R}^n"#, "ℝⁿ"), (#"\{(1,0), (0,1)\}"#, "{(1,0), (0,1)}"),
            (#"\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}"#, "[1 2; 3 4]"), (#"\|v\| = \sqrt{v_1^2 + \dots + v_n^2}"#, "‖v‖ = √(v₁² + ⋯ + vₙ²)"),
            (#"f(x) = \begin{cases} x & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases}"#, "f(x) = { x if x > 0; 0 otherwise"),
            (#"2 \times 4096 = 2^{31} \text{ bytes}"#, "2 × 4096 = 2³¹ bytes"), (#"\hat{y} = \sigma(W^\top x)"#, "ŷ = σ(Wᵀ x)"), (#"\text{top\_p}"#, "top_p"),
        ]
        for (tex, plain) in expected { XCTAssertEqual(MathTeX.plain(tex), plain, tex) }
    }

    func testSpokenForm() {
        let expected: [(String, String)] = [
            (#"\Theta(n^2)"#, "Theta of n squared"), (#"O(n \log n)"#, "O of n log n"), (#"T(n)=T(n-1)+n"#, "T of n, equals T of n minus 1, plus n"),
            (#"\sum_{i=1}^{n} i"#, "the sum from i equals 1 to n of i"), (#"\frac{1}{2}"#, "1 over 2"), (#"2^{31}"#, "2 to the power 31"), (#"n^3"#, "n cubed"),
            (#"\log_2 n"#, "log base 2 n"), (#"O(\sqrt{n})"#, "O of the square root of n"), (#"O(n!)"#, "O of n factorial"), (#"d_k"#, "d sub k"),
            (#"f(-3) + f(2)"#, "f of negative 3, plus f of 2"), (#"x \le 5"#, "x is less than or equal to 5"), (#"2.15 \times 10^9"#, "2.15 times 10 to the power 9"),
            (#"\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}"#, "the 2 by 2 matrix, row 1: 1, 2; row 2: 3, 4"), (#"\|v\|"#, "the norm of v"), (#"|x|"#, "the absolute value of x"),
            (#"\kappa = \frac{p_o - p_e}{1 - p_e}"#, "kappa equals the fraction p sub o minus p sub e, over 1 minus p sub e"),
        ]
        for (tex, spoken) in expected { XCTAssertEqual(MathTeX.spoken(tex), spoken, tex) }
    }

    func testVoiceOverNeverReadsLaTeX() {
        XCTAssertEqual(RichText.spoken(#"An algorithm runs in \(O(n^2)\) time and also in \(\Omega(n)\) time."#), "An algorithm runs in O of n squared time and also in Omega of n time.")
        XCTAssertEqual(RichText.spoken(#"What is the product \[ \begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix} \]"#), "What is the product the 2 by 2 matrix, row 1: 1, 2; row 2: 3, 4.")
        XCTAssertEqual(RichText.spoken("Use `max_tokens` and **nothing** else."), "Use max_tokens and nothing else.")
    }

    // MARK: The verdict's drawing

    func testAnAnswerDecodesWithAndWithoutItsFigure() throws {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let with = try decoder.decode(AnswerResult.self, from: Data(#"{"response":"2","verdict":"correct","feedback":"Yes","correct_index":2,"figure":"<svg viewBox=\"0 0 10 10\"></svg>","figure_alt":"A chart"}"#.utf8))
        XCTAssertEqual(with.figureAlt, "A chart")
        XCTAssertNotNil(with.figure)
        let null = try decoder.decode(AnswerResult.self, from: Data(#"{"response":"2","verdict":"correct","feedback":"Yes","figure":null,"figure_alt":null}"#.utf8))
        XCTAssertNil(null.figure)
        let older = try decoder.decode(AnswerResult.self, from: Data(#"{"response":"2","verdict":"correct","feedback":"Yes"}"#.utf8))
        XCTAssertNil(older.figure)
    }
}

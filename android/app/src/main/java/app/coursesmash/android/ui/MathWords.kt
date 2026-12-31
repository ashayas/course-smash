package app.coursesmash.android.ui

/**
 * A LaTeX formula in plain Unicode: "\Theta(n^2)" becomes "Θ(n²)" and "\frac{n(n+1)}{2}" becomes "(n(n+1))/2".
 * It is what a screen reader says for a formula, and what is shown if KaTeX can't read one. It covers the LaTeX
 * that questions use, and anything else comes out as its name without the backslash.
 */
fun unicodeMath(tex: String): String = MathReader(tex).read().replace(Regex("""\s+"""), " ").trim()

private val SYMBOLS = mapOf(
    "alpha" to "α", "beta" to "β", "gamma" to "γ", "delta" to "δ", "epsilon" to "ε", "varepsilon" to "ε", "zeta" to "ζ", "eta" to "η",
    "theta" to "θ", "vartheta" to "θ", "iota" to "ι", "kappa" to "κ", "lambda" to "λ", "mu" to "μ", "nu" to "ν", "xi" to "ξ", "pi" to "π",
    "rho" to "ρ", "sigma" to "σ", "tau" to "τ", "upsilon" to "υ", "phi" to "φ", "varphi" to "φ", "chi" to "χ", "psi" to "ψ", "omega" to "ω",
    "Gamma" to "Γ", "Delta" to "Δ", "Theta" to "Θ", "Lambda" to "Λ", "Xi" to "Ξ", "Pi" to "Π", "Sigma" to "Σ", "Phi" to "Φ", "Psi" to "Ψ", "Omega" to "Ω",
    "times" to " × ", "cdot" to " · ", "div" to " ÷ ", "pm" to " ± ", "mp" to " ∓ ", "ast" to " * ", "star" to " * ", "circ" to "∘", "bullet" to " · ",
    "le" to " ≤ ", "leq" to " ≤ ", "ge" to " ≥ ", "geq" to " ≥ ", "ne" to " ≠ ", "neq" to " ≠ ", "approx" to " ≈ ", "equiv" to " ≡ ", "sim" to " ~ ",
    "ll" to " ≪ ", "gg" to " ≫ ", "propto" to " ∝ ", "lt" to " < ", "gt" to " > ",
    "in" to " ∈ ", "notin" to " ∉ ", "subset" to " ⊂ ", "subseteq" to " ⊆ ", "supset" to " ⊃ ", "supseteq" to " ⊇ ", "cup" to " ∪ ", "cap" to " ∩ ",
    "setminus" to " ∖ ", "emptyset" to "∅", "varnothing" to "∅", "forall" to "∀", "exists" to "∃", "neg" to "¬", "lnot" to "¬",
    "land" to " ∧ ", "wedge" to " ∧ ", "lor" to " ∨ ", "vee" to " ∨ ", "oplus" to " ⊕ ", "otimes" to " ⊗ ",
    "to" to " → ", "rightarrow" to " → ", "leftarrow" to " ← ", "Rightarrow" to " ⇒ ", "Leftarrow" to " ⇐ ", "implies" to " ⇒ ", "iff" to " ⇔ ",
    "leftrightarrow" to " ↔ ", "Leftrightarrow" to " ⇔ ", "mapsto" to " ↦ ", "gets" to " ← ",
    "infty" to "∞", "partial" to "∂", "nabla" to "∇", "sum" to "∑", "prod" to "∏", "int" to "∫", "ell" to "ℓ", "hbar" to "ℏ", "prime" to "′",
    "dots" to "…", "ldots" to "…", "cdots" to "…", "vdots" to "⋮", "ddots" to "⋱", "dotsc" to "…", "dotsb" to "…",
    "lfloor" to "⌊", "rfloor" to "⌋", "lceil" to "⌈", "rceil" to "⌉", "langle" to "⟨", "rangle" to "⟩",
    "lVert" to "‖", "rVert" to "‖", "Vert" to "‖", "lvert" to "|", "rvert" to "|", "vert" to "|", "mid" to " | ", "parallel" to " ∥ ", "perp" to " ⊥ ",
    "lbrace" to "{", "rbrace" to "}", "lbrack" to "[", "rbrack" to "]", "backslash" to "\\", "angle" to "∠", "degree" to "°", "top" to "⊤", "bot" to "⊥",
    "quad" to " ", "qquad" to " ", "space" to " ", "colon" to ": ", "bmod" to " mod ", "pmod" to " mod ", "mod" to " mod ",
)

/** Commands that only change how their argument looks, so the argument is read as it is. */
private val STYLES = setOf(
    "mathrm", "mathbf", "mathit", "mathsf", "mathtt", "mathcal", "mathfrak", "mathscr", "boldsymbol", "bm", "operatorname", "textbf", "textit",
    "textrm", "textsf", "texttt", "text", "mbox", "hbox", "overline", "underline", "bar", "hat", "widehat", "tilde", "widetilde", "vec", "dot",
    "ddot", "overrightarrow", "boxed", "phantom", "underbrace", "overbrace",
)

/** Commands with nothing to say: sizes, spacing and delimiters' "left" and "right". */
private val SILENT = setOf(
    "left", "right", "middle", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr", "displaystyle",
    "textstyle", "scriptstyle", "scriptscriptstyle", "limits", "nolimits", "nonumber", "notag", "hline", "tiny", "small", "normalsize", "large",
    "Large", "rm", "bf", "it",
)

private val DOUBLE_STRUCK = mapOf("R" to "ℝ", "N" to "ℕ", "Z" to "ℤ", "Q" to "ℚ", "C" to "ℂ", "P" to "ℙ", "E" to "𝔼", "F" to "𝔽")

private const val RAISED = "0⁰1¹2²3³4⁴5⁵6⁶7⁷8⁸9⁹+⁺-⁻−⁻=⁼(⁽)⁾aᵃbᵇcᶜdᵈeᵉfᶠgᵍhʰiⁱjʲkᵏlˡmᵐnⁿoᵒpᵖrʳsˢtᵗuᵘvᵛwʷxˣyʸzᶻTᵀ"
private const val LOWERED = "0₀1₁2₂3₃4₄5₅6₆7₇8₈9₉+₊-₋−₋=₌(₍)₎aₐeₑhₕiᵢjⱼkₖlₗmₘnₙoₒpₚrᵣsₛtₜuᵤvᵥxₓ"

private fun table(pairs: String): Map<Char, Char> = pairs.chunked(2).associate { it[0] to it[1] }
private val SUPERSCRIPT = table(RAISED)
private val SUBSCRIPT = table(LOWERED)

private class MathReader(private val tex: String) {
    private var at = 0

    /** Reads up to the end, or to the brace that closes the group this was called for. */
    fun read(): String {
        val out = StringBuilder()
        while (at < tex.length) {
            val char = tex[at]
            when {
                char == '}' -> return out.toString()
                char == '^' || char == '_' -> {
                    at += 1
                    out.append(script(argument(), raised = char == '^'))
                }
                else -> out.append(token())
            }
        }
        return out.toString()
    }

    /** One group in braces, one command or one character. */
    private fun token(): String {
        val char = tex[at]
        at += 1
        return when (char) {
            '{' -> read().also { if (at < tex.length) at += 1 }
            '\\' -> command()
            '&', '~' -> " "
            '$' -> ""
            else -> char.toString()
        }
    }

    /** What a command takes: the next group, command or character, with spaces before it skipped. */
    private fun argument(): String {
        while (at < tex.length && tex[at] == ' ') at += 1
        return if (at >= tex.length || tex[at] == '}') "" else token()
    }

    private fun command(): String {
        if (at >= tex.length) return ""
        if (!tex[at].isLetter()) {
            // A symbol after the backslash: an escaped character, a space, or the end of a row.
            val symbol = tex[at]
            at += 1
            return when (symbol) {
                '\\' -> "; "
                ',', ';', ':', ' ', '>' -> " "
                '!' -> ""
                '|' -> "‖"
                else -> symbol.toString()
            }
        }
        val start = at
        while (at < tex.length && tex[at].isLetter()) at += 1
        val name = tex.substring(start, at)
        return when (name) {
            "frac", "dfrac", "tfrac", "cfrac" -> "${atom(argument())}/${atom(argument())}"
            "binom", "dbinom", "tbinom" -> "(${argument()} choose ${argument()})"
            "sqrt" -> {
                val root = if (at < tex.length && tex[at] == '[') tex.substring(at + 1, tex.indexOf(']', at).takeIf { it > 0 } ?: tex.length).also { at += it.length + 2 } else null
                val body = atom(argument())
                when (root) { null -> "√$body"; "3" -> "∛$body"; else -> "${script(unicodeMath(root), raised = true)}√$body" }
            }
            "mathbb" -> argument().let { DOUBLE_STRUCK[it.trim()] ?: it }
            "begin" -> environment(argument().trim())
            "end" -> { argument(); "" }
            "not" -> "not "
            in STYLES -> argument()
            in SILENT -> ""
            else -> SYMBOLS[name] ?: name
        }
    }

    /** A matrix or a list of cases, read row by row: "[1 2; 3 4]". */
    private fun environment(name: String): String {
        val close = "\\end{$name}"
        val end = tex.indexOf(close, at).takeIf { it >= 0 } ?: tex.length
        var body = tex.substring(at, end)
        at = minOf(tex.length, end + close.length)
        // "array" and its like start with a column layout.
        if (name.startsWith("array") || name == "tabular") body = body.trimStart().replace(Regex("""^\{[^}]*\}"""), "")
        val rows = body.split("\\\\").map { row -> row.split('&').map(::unicodeMath).filter { it.isNotEmpty() }.joinToString(" ") }.filter { it.isNotEmpty() }
        return when {
            name.endsWith("matrix") || name.startsWith("array") -> "[${rows.joinToString("; ")}]"
            name == "cases" -> "{ ${rows.joinToString("; ")} }"
            else -> rows.joinToString("; ")
        }
    }

    /** Brackets around anything that would read wrongly beside a fraction bar or under a root. */
    private fun atom(text: String): String = text.trim().let { if (it.all(Char::isLetterOrDigit)) it else "($it)" }

    private fun script(text: String, raised: Boolean): String {
        val plain = text.trim()
        if (plain.isEmpty()) return ""
        val table = if (raised) SUPERSCRIPT else SUBSCRIPT
        if (plain.all { it in table }) return plain.map { table.getValue(it) }.joinToString("")
        return if (raised) " to the power ${atom(plain)} " else " sub ${atom(plain)} "
    }
}

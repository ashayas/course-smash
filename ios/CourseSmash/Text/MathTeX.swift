import Foundation

/// LaTeX as the models write it, worked on as text before and around typesetting:
/// - `prepare` rewrites commands SwiftMath doesn't know into ones it does,
/// - `pieces` breaks a long formula at its top-level relations and operators, so a line can wrap between them,
/// - `plain` is the readable form shown when a formula still can't be typeset,
/// - `spoken` is what VoiceOver reads.
/// Nothing here draws, so all of it can be tested without a screen.
enum MathTeX {
    // MARK: Tokens

    struct Token: Equatable {
        enum Kind { case command, char, open, close, space }
        var kind: Kind
        var text: String

        /// A command's name without its backslash: "frac", or "{" for \{.
        var name: String { kind == .command ? String(text.dropFirst()) : "" }
        func isCommand(_ name: String) -> Bool { kind == .command && self.name == name }
        func isChar(_ character: Character) -> Bool { kind == .char && text == String(character) }

        static func command(_ name: String) -> Token { Token(kind: .command, text: "\\" + name) }
        static func char(_ character: Character) -> Token { Token(kind: .char, text: String(character)) }
        static let open = Token(kind: .open, text: "{")
        static let close = Token(kind: .close, text: "}")
        static let space = Token(kind: .space, text: " ")
    }

    static func tokens(_ tex: String) -> [Token] {
        let characters = Array(tex)
        var tokens: [Token] = []
        var index = 0
        while index < characters.count {
            let character = characters[index]
            if character == "\\" {
                var end = index + 1
                while end < characters.count, characters[end].isASCII, characters[end].isLetter { end += 1 }
                if end == index + 1, end < characters.count { end += 1 } // \{ \, \\ and the like
                tokens.append(Token(kind: .command, text: String(characters[index..<end])))
                index = end
            } else if character.isWhitespace {
                while index < characters.count, characters[index].isWhitespace { index += 1 }
                tokens.append(.space)
            } else {
                tokens.append(character == "{" ? .open : character == "}" ? .close : .char(character))
                index += 1
            }
        }
        return tokens
    }

    /// Tokens back to LaTeX. A command that ends in a letter is kept apart from a letter that follows it.
    static func string(_ tokens: [Token]) -> String {
        var text = ""
        for (index, token) in tokens.enumerated() {
            text += token.text
            if token.kind == .command, token.text.last?.isLetter == true, index + 1 < tokens.count,
               tokens[index + 1].kind == .char, tokens[index + 1].text.first?.isLetter == true { text += " " }
        }
        return text
    }

    // MARK: Shims

    /// Commands SwiftMath 1.7.3 refuses, and what it accepts in their place.
    private static let renames: [String: String] = [
        "dotsc": #"\ldots"#, "dotso": #"\ldots"#, "dotsb": #"\cdots"#, "dotsm": #"\cdots"#, "dotsi": #"\cdots"#,
        "lVert": #"\|"#, "rVert": #"\|"#, "lvert": "|", "rvert": "|", "lbrack": "[", "rbrack": "]",
        "tfrac": #"\frac"#, "dfrac": #"\frac"#, "cfrac": #"\frac"#, "tbinom": #"\binom"#, "dbinom": #"\binom"#,
        "operatorname": #"\mathrm"#, "boldsymbol": #"\mathbf"#, "bm": #"\mathbf"#, "mathscr": #"\mathcal"#,
        "mathds": #"\mathbb"#, "mathbbm": #"\mathbb"#,
        "textsc": #"\text"#, "emph": #"\text"#, "mbox": #"\text"#, "hbox": #"\text"#, "textnormal": #"\text"#, "textup": #"\text"#,
        "implies": #"\Longrightarrow"#, "impliedby": #"\Longleftarrow"#,
        ":": #"\>"#, "bmod": #"\ \mathrm{mod}\ "#, "mod": #"\ \mathrm{mod}\ "#,
        "argmax": #"\mathrm{argmax}"#, "argmin": #"\mathrm{argmin}"#, "tr": #"\mathrm{tr}"#,
        "varnothing": #"\emptyset"#, "geqslant": #"\geq"#, "leqslant": #"\leq"#,
        "coloneqq": ":=",
        // SwiftMath has no glyph for these, or the wrong one (it sets \\varsigma as a rho). As characters they fail
        // `canTypeset`, so the formula is shown in its plain form, which has them all.
        "lesssim": "≲", "gtrsim": "≳", "nless": "≮", "ngtr": "≯", "triangleq": "≜",
        "checkmark": "✓", "nsubseteq": "⊈", "complement": "∁", "varsigma": "ς",
    ]

    /// Symbols typed as characters, and the commands SwiftMath knows them by.
    private static let typed: [Character: String] = {
        let entries = "≤le ≥ge ≠ne ≈approx ×times ·cdot ⋅cdot →to ±pm ∈in ∉notin ⊂subset ⊆subseteq ⊇supseteq ∪cup ∩cap ∝propto ≡equiv ≪ll ≫gg ∘circ ⊙odot ⊗otimes ⊕oplus ∞infty ∇nabla ∂partial ∑sum ∏prod ∫int ∀forall ∃exists ∅emptyset ℓell …ldots ⋯cdots ‖| "
            + "αalpha βbeta γgamma δdelta εepsilon ζzeta ηeta θtheta ιiota κkappa λlambda μmu νnu ξxi πpi ρrho σsigma τtau υupsilon φphi χchi ψpsi ωomega ϕphi ϵepsilon ΓGamma ΔDelta ΘTheta ΛLambda ΞXi ΠPi ΣSigma ΦPhi ΨPsi ΩOmega"
        return Dictionary(uniqueKeysWithValues: entries.split(separator: " ").map { ($0.first!, String($0.dropFirst())) })
    }()

    /// Whether SwiftMath will draw every character of a prepared formula. It leaves out the ones it doesn't know
    /// without saying so, and "a ≲ b" would read "a b".
    static func canTypeset(_ prepared: String) -> Bool {
        prepared.unicodeScalars.allSatisfy { $0.isASCII || ("\u{0410}"..."\u{044F}").contains($0) || "áéíóúýàèìòùâêîôûäëïöüÿãñõçøåæœß".unicodeScalars.contains($0) }
            && !tokens(prepared).contains { $0.isChar("$") || $0.isChar("#") || $0.isChar("%") }
    }

    /// Commands that only change size or grouping. They go, and what they wrapped stays.
    private static let dropped: Set<String> = [
        "mathop", "mathrel", "mathbin", "mathord", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr",
        "biggl", "biggr", "Biggl", "Biggr", "bigm", "Bigm", "middle", "cancel", "boxed", "underbrace", "overbrace",
        "substack", "hline", "nonumber", "notag",
    ]

    private static let environments: [String: String] = [
        "array": "matrix", "smallmatrix": "matrix", "align": "aligned", "align*": "aligned", "aligned*": "aligned",
        "alignat": "aligned", "alignat*": "aligned", "gathered": "gather", "gather*": "gather",
        "dcases": "cases", "cases*": "cases", "pmatrix*": "pmatrix", "bmatrix*": "bmatrix", "matrix*": "matrix",
    ]

    /// Environments that only say "this is a formula". Their contents stay.
    private static let wrappers: Set<String> = ["equation", "equation*", "displaymath", "math"]

    /// Rewrites what SwiftMath can't parse into what it can. Formulas it already accepts come back unchanged in meaning.
    static func prepare(_ tex: String) -> String {
        let source = tokens(tex)
        var out: [Token] = []
        var index = 0

        func next(from start: Int) -> Int {
            var at = start
            while at < source.count, source[at].kind == .space { at += 1 }
            return at
        }
        /// The tokens inside the braces that start at or after `start`, and the index after the closing brace.
        func group(from start: Int) -> (inner: [Token], end: Int)? {
            let begin = next(from: start)
            guard begin < source.count, source[begin].kind == .open else { return nil }
            var depth = 0
            for at in begin..<source.count {
                if source[at].kind == .open { depth += 1 }
                if source[at].kind == .close {
                    depth -= 1
                    if depth == 0 { return (Array(source[(begin + 1)..<at]), at + 1) }
                }
            }
            return nil
        }
        func insert(_ replacement: String) { out.append(contentsOf: tokens(replacement)) }

        while index < source.count {
            let token = source[index]
            index += 1
            guard token.kind == .command else {
                if token.kind == .char, let character = token.text.first, let name = typed[character] { out.append(.command(name)) }
                else if token.isChar("−") || token.isChar("–") { out.append(.char("-")) }
                else if token.isChar("~") { out.append(.command(" ")) }
                else { out.append(token) }
                continue
            }
            let name = token.name
            switch name {
            case "dots":
                // Between operators the dots sit on the axis, as they do in print; in a list they sit on the baseline.
                let before = out.last { $0.kind != .space }, after = next(from: index) < source.count ? source[next(from: index)] : nil
                insert([before, after].contains { $0.map(isOperator) ?? false } ? #"\cdots"# : #"\ldots"#)
            case "operatorname":
                insert(#"\mathrm"#)
                if next(from: index) < source.count, source[next(from: index)].isChar("*") { index = next(from: index) + 1 }
            case "phantom", "hphantom", "vphantom", "hspace", "vspace", "label", "tag":
                if let argument = group(from: index) { index = argument.end }
                if name == "phantom" || name == "hphantom" || name == "hspace" { insert(#"\;"#) }
            case "stackrel", "overset", "underset", "xrightarrow", "xleftarrow":
                // SwiftMath has no way to stack one thing on another, so the small part becomes a script.
                guard let first = group(from: index) else { break }
                if name == "xrightarrow" || name == "xleftarrow" {
                    index = first.end
                    insert(name == "xrightarrow" ? #"{\longrightarrow}^{"# : #"{\longleftarrow}^{"#)
                    insert(prepare(string(first.inner)) + "}")
                } else if let second = group(from: first.end) {
                    index = second.end
                    insert("{" + prepare(string(second.inner)) + "}" + (name == "underset" ? "_" : "^") + "{" + prepare(string(first.inner)) + "}")
                }
            case "pmod":
                guard let argument = group(from: index) else { break }
                index = argument.end
                insert(#"\ (\mathrm{mod}\ "# + prepare(string(argument.inner)) + ")")
            case "not":
                let at = next(from: index)
                if at < source.count, source[at].isChar("=") { insert(#"\neq"#); index = at + 1 }
                else if at < source.count, source[at].isCommand("in") { insert(#"\notin"#); index = at + 1 }
            case "begin", "end":
                guard let argument = group(from: index) else { out.append(token); break }
                index = argument.end
                let environment = string(argument.inner).trimmingCharacters(in: .whitespaces)
                if wrappers.contains(environment) { break }
                out.append(token)
                insert("{" + (environments[environment] ?? environment) + "}")
                // An array's column letters, \begin{array}{cc}, have no place in a matrix.
                if name == "begin", environment == "array" || environment.hasPrefix("alignat"), let columns = group(from: index) { index = columns.end }
            default:
                if dropped.contains(name) { break }
                if let replacement = renames[name] { insert(replacement) } else { out.append(token) }
            }
        }
        return string(twoColumnCases(out))
    }

    /// SwiftMath's cases needs two columns in every row. A row with no "&" gets an empty second column.
    private static func twoColumnCases(_ tokens: [Token]) -> [Token] {
        var tokens = tokens
        var index = 0
        while index + 7 < tokens.count {
            defer { index += 1 }
            guard tokens[index].isCommand("begin"), tokens[index + 1].kind == .open,
                  string(Array(tokens[(index + 2)...(index + 6)])) == "cases", tokens.count > index + 7, tokens[index + 7].kind == .close else { continue }
            var braces = 0, nested = 0, hasColumn = false, at = index + 8
            while at < tokens.count {
                let token = tokens[at]
                if token.kind == .open { braces += 1 }
                if token.kind == .close { braces -= 1 }
                if token.isCommand("begin") { nested += 1 }
                let ends = token.isCommand("end") && nested == 0
                if token.isCommand("end"), nested > 0 { nested -= 1 }
                if braces == 0, nested == 0 {
                    if token.isChar("&") { hasColumn = true }
                    if token.isCommand("\\") || ends {
                        if !hasColumn { tokens.insert(.char("&"), at: at); at += 1 }
                        hasColumn = false
                    }
                }
                if ends { break }
                at += 1
            }
        }
        return tokens
    }

    // MARK: Breaking a long formula

    private static let relations: Set<String> = [
        "approx", "le", "leq", "ge", "geq", "ne", "neq", "equiv", "sim", "simeq", "cong", "propto", "ll", "gg",
        "to", "rightarrow", "Rightarrow", "Longrightarrow", "longrightarrow", "leftarrow", "Leftarrow", "leftrightarrow",
        "Leftrightarrow", "iff", "in", "notin", "subset", "subseteq", "supset", "supseteq", "mapsto",
    ]
    private static let binaries: Set<String> = [
        "times", "cdot", "pm", "mp", "div", "cup", "cap", "oplus", "otimes", "odot", "circ", "setminus", "land", "lor", "wedge", "vee",
    ]

    private static func isRelation(_ token: Token) -> Bool {
        token.kind == .command ? relations.contains(token.name) : token.kind == .char && "=<>".contains(token.text)
    }
    private static func isBinary(_ token: Token) -> Bool {
        token.kind == .command ? binaries.contains(token.name) : token.kind == .char && "+-".contains(token.text)
    }
    private static func isOperator(_ token: Token) -> Bool { isRelation(token) || isBinary(token) }

    /// The formula cut before each top-level relation and binary operator, so text can wrap between the pieces.
    /// It never cuts inside braces, \left…\right or an environment, and with `keepParentheses` not inside ( ) or [ ] either.
    /// Each piece is a formula of its own, and a piece that starts with a binary operator carries the space that follows it.
    static func pieces(_ tex: String, keepParentheses: Bool = true) -> [String] {
        let all = tokens(tex)
        // Parentheses that don't pair up, as in the interval [0, 1), can't be counted.
        var open = 0, paired = true
        for token in all where token.kind == .char {
            if "([".contains(token.text) { open += 1 }
            if ")]".contains(token.text) { open -= 1; if open < 0 { paired = false } }
        }
        let countParentheses = keepParentheses && paired && open == 0

        var cuts: [Int] = []
        var depth = 0
        var argument = false // the token after ^ or _ is a script, not part of the line
        var operand = false // the last thing was something an operator can follow
        for (index, token) in all.enumerated() where token.kind != .space {
            if argument, token.kind != .open {
                argument = false
                operand = true
                continue
            }
            argument = false
            switch token.kind {
            case .open: depth += 1
            case .close: depth -= 1; operand = true
            case .command where token.name == "left" || token.name == "begin": depth += 1
            case .command where token.name == "right" || token.name == "end": depth -= 1; operand = true
            case .command where token.name == "\\": return [tex]
            case .char where token.text == "&": if depth == 0 { return [tex] }
            case .char where token.text == "^" || token.text == "_": argument = true
            case .char where countParentheses && "([".contains(token.text): depth += 1; operand = false
            case .char where countParentheses && ")]".contains(token.text): depth -= 1; operand = true
            default:
                if depth == 0, isRelation(token) || (isBinary(token) && operand) {
                    if index > 0 { cuts.append(index) }
                    operand = false
                } else {
                    operand = !isOperator(token) && !token.isChar("(") && !token.isChar("[") && !token.isChar(",")
                }
            }
        }
        guard !cuts.isEmpty else { return [tex] }

        var pieces: [String] = []
        var start = 0
        for end in cuts + [all.count] {
            var piece = Array(all[start..<end])
            // On its own an operator is typeset as a sign, tight against what follows. Give it back its space.
            if start > 0, let first = piece.first, isBinary(first) { piece.insert(.command(">"), at: 1) }
            let text = string(piece).trimmingCharacters(in: .whitespaces)
            if !text.isEmpty { pieces.append(text) }
            start = end
        }
        return pieces
    }

    // MARK: Reading a formula

    indirect enum Node {
        case char(Character)
        /// A command with no arguments, by name: "alpha", "times", or "{" for \{.
        case symbol(String)
        case group([Node])
        /// Words, from \text{…} and the like.
        case text(String)
        case fraction([Node], [Node], binomial: Bool)
        case root(index: [Node]?, [Node])
        case superscript([Node])
        case `subscript`([Node])
        case accent(String, [Node])
        case styled(String, [Node])
        /// An environment: its name and its rows of cells.
        case table(String, [[[Node]]])
        case space
    }

    private static let wordCommands: Set<String> = ["text", "textrm", "textbf", "textit", "texttt", "textsf"]
    private static let styleCommands: Set<String> = ["mathrm", "mathit", "mathsf", "mathtt", "mathbf", "mathcal", "mathbb", "mathfrak"]
    private static let accents: Set<String> = ["bar", "overline", "underline", "hat", "widehat", "tilde", "widetilde", "vec", "dot", "ddot"]
    private static let silent: Set<String> = ["limits", "nolimits", "displaystyle", "textstyle", "scriptstyle", "scriptscriptstyle"]

    private struct Parser {
        let tokens: [Token]
        var index = 0

        mutating func skipSpaces() {
            while index < tokens.count, tokens[index].kind == .space { index += 1 }
        }

        /// Reads until a closing brace that isn't ours, or a token `stop` names.
        mutating func list(stop: (Token) -> Bool = { _ in false }) -> [Node] {
            var nodes: [Node] = []
            while index < tokens.count {
                let token = tokens[index]
                if token.kind == .close || stop(token) { break }
                index += 1
                switch token.kind {
                case .space: nodes.append(.space)
                case .open:
                    nodes.append(.group(list()))
                    if index < tokens.count, tokens[index].kind == .close { index += 1 }
                case .char:
                    if token.text == "^" { nodes.append(.superscript(argument())) }
                    else if token.text == "_" { nodes.append(.subscript(argument())) }
                    else if let character = token.text.first { nodes.append(.char(character)) }
                case .command: nodes.append(contentsOf: command(token.name))
                case .close: break
                }
            }
            return nodes
        }

        /// One argument: a braced group, or the single token that stands for one.
        mutating func argument() -> [Node] {
            skipSpaces()
            guard index < tokens.count else { return [] }
            let token = tokens[index]
            switch token.kind {
            case .open:
                index += 1
                let nodes = list()
                if index < tokens.count, tokens[index].kind == .close { index += 1 }
                return nodes
            case .command:
                index += 1
                return command(token.name)
            case .char:
                index += 1
                return token.text.first.map { [.char($0)] } ?? []
            default: return []
            }
        }

        /// The tokens of a braced group, unread.
        mutating func raw() -> [Token] {
            skipSpaces()
            guard index < tokens.count, tokens[index].kind == .open else { return [] }
            var depth = 0
            let start = index + 1
            while index < tokens.count {
                if tokens[index].kind == .open { depth += 1 }
                if tokens[index].kind == .close { depth -= 1 }
                index += 1
                if depth == 0 { return Array(tokens[start..<(index - 1)]) }
            }
            return Array(tokens[min(start, tokens.count)...])
        }

        mutating func command(_ name: String) -> [Node] {
            if MathTeX.wordCommands.contains(name) { return [.text(MathTeX.words(raw()))] }
            if MathTeX.styleCommands.contains(name) {
                // \mathrm{softmax} is a word. \mathbf{W}^\top is a styled letter.
                let start = index
                let inner = raw()
                let isWord = inner.count > 1 && inner.allSatisfy { $0.kind == .char && $0.text.first?.isLetter == true }
                if isWord, name != "mathbb", name != "mathcal" { return [.text(MathTeX.words(inner))] }
                index = start
                return [.styled(name, argument())]
            }
            if MathTeX.accents.contains(name) { return [.accent(name, argument())] }
            if MathTeX.silent.contains(name) { return [] }
            switch name {
            case "frac", "binom":
                let top = argument()
                return [.fraction(top, argument(), binomial: name == "binom")]
            case "sqrt":
                skipSpaces()
                var degree: [Node]?
                if index < tokens.count, tokens[index].isChar("[") {
                    index += 1
                    degree = list { $0.isChar("]") }
                    if index < tokens.count { index += 1 }
                }
                return [.root(index: degree, argument())]
            case "left", "right":
                // The delimiter that follows is read as itself. "\left." is no delimiter at all.
                skipSpaces()
                if index < tokens.count, tokens[index].isChar(".") { index += 1 }
                return []
            case "begin":
                let environment = MathTeX.string(raw())
                var rows: [[[Node]]] = [[]]
                while index < tokens.count {
                    rows[rows.count - 1].append(list { $0.isChar("&") || $0.isCommand("\\") || $0.isCommand("end") })
                    guard index < tokens.count else { break }
                    let token = tokens[index]
                    index += 1
                    if token.isChar("&") { continue }
                    if token.isCommand("\\") { rows.append([]); continue }
                    if token.isCommand("end") { _ = raw() }
                    break
                }
                // A row break after the last row is not a row.
                rows = rows.filter { row in row.contains { !MathTeX.isBlank($0) } }
                return [.table(environment, rows)]
            case "end":
                _ = raw()
                return []
            default:
                return [.symbol(name)]
            }
        }
    }

    static func parse(_ tex: String) -> [Node] {
        var parser = Parser(tokens: tokens(prepare(tex)))
        var nodes: [Node] = []
        // A stray closing brace is skipped, not a reason to stop reading.
        while parser.index < parser.tokens.count {
            nodes.append(contentsOf: parser.list())
            if parser.index < parser.tokens.count { parser.index += 1 }
        }
        return nodes
    }

    private static func isBlank(_ nodes: [Node]) -> Bool {
        nodes.allSatisfy { if case .space = $0 { return true } else { return false } }
    }

    /// The words inside \text{…}: escapes become their characters and nothing else is read as math.
    private static func words(_ tokens: [Token]) -> String {
        var text = ""
        for token in tokens {
            switch token.kind {
            case .space: text += " "
            case .open, .close: break
            case .char: text += token.text == "$" ? "" : token.text == "~" ? " " : token.text
            case .command:
                let name = token.name
                text += name.count == 1 && name.first?.isLetter == false ? (name == "\\" ? " " : name) : name
            }
        }
        return text
    }

    // MARK: Plain text

    private static let glyphs: [String: String] = [
        "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε", "varepsilon": "ε", "zeta": "ζ", "eta": "η",
        "theta": "θ", "vartheta": "ϑ", "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ", "pi": "π",
        "rho": "ρ", "sigma": "σ", "varsigma": "ς", "tau": "τ", "upsilon": "υ", "phi": "φ", "varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω",
        "Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π", "Sigma": "Σ", "Upsilon": "Υ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
        "infty": "∞", "sum": "∑", "prod": "∏", "int": "∫", "partial": "∂", "nabla": "∇", "ldots": "…", "cdots": "⋯", "vdots": "⋮", "ddots": "⋱",
        "top": "⊤", "ell": "ℓ", "lceil": "⌈", "rceil": "⌉", "lfloor": "⌊", "rfloor": "⌋", "langle": "⟨", "rangle": "⟩",
        "forall": "∀", "exists": "∃", "emptyset": "∅", "neg": "¬", "lnot": "¬", "star": "⋆", "ast": "∗", "bullet": "•", "dagger": "†",
        "angle": "∠", "prime": "′", "hbar": "ℏ", "Re": "ℜ", "aleph": "ℵ", "triangle": "△", "square": "□", "checkmark": "✓", "complement": "∁", "degree": "°",
        "|": "‖", "Vert": "‖", "vert": "|", "lbrace": "{", "rbrace": "}", "backslash": "∖", "uparrow": "↑", "downarrow": "↓",
        "{": "{", "}": "}", "%": "%", "$": "$", "#": "#", "_": "_", "&": "&",
        "quad": " ", "qquad": " ", ",": " ", ";": " ", ">": " ", " ": " ", "!": "", "\\": "; ",
    ]
    /// Relations and operators, which get a space on each side.
    private static let spaced: [String: String] = [
        "times": "×", "cdot": "·", "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ne": "≠", "neq": "≠", "approx": "≈", "equiv": "≡",
        "sim": "∼", "simeq": "≃", "cong": "≅", "propto": "∝", "ll": "≪", "gg": "≫", "pm": "±", "mp": "∓", "div": "÷",
        "to": "→", "rightarrow": "→", "longrightarrow": "→", "Rightarrow": "⇒", "Longrightarrow": "⇒", "leftarrow": "←", "longleftarrow": "←",
        "gets": "←", "Leftarrow": "⇐", "Longleftarrow": "⇐", "leftrightarrow": "↔", "Leftrightarrow": "⇔", "iff": "⇔", "mapsto": "↦",
        "in": "∈", "notin": "∉", "subset": "⊂", "subseteq": "⊆", "supset": "⊃", "supseteq": "⊇", "cup": "∪", "cap": "∩",
        "mid": "|", "circ": "∘", "odot": "⊙", "oplus": "⊕", "otimes": "⊗", "land": "∧", "wedge": "∧", "lor": "∨", "vee": "∨",
        "setminus": "∖", "perp": "⊥", "parallel": "∥",
        "lesssim": "≲", "gtrsim": "≳", "nless": "≮", "ngtr": "≯", "triangleq": "≜", "nsubseteq": "⊈",
    ]
    private static let raised: [Character: Character] = [
        "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
        "+": "⁺", "−": "⁻", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", "n": "ⁿ", "i": "ⁱ", "k": "ᵏ", "x": "ˣ", "T": "ᵀ", "⊤": "ᵀ", "′": "′",
    ]
    private static let lowered: [Character: Character] = [
        "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
        "+": "₊", "−": "₋", "-": "₋", "=": "₌", "(": "₍", ")": "₎", "a": "ₐ", "e": "ₑ", "h": "ₕ", "i": "ᵢ", "j": "ⱼ", "k": "ₖ",
        "l": "ₗ", "m": "ₘ", "n": "ₙ", "o": "ₒ", "p": "ₚ", "r": "ᵣ", "s": "ₛ", "t": "ₜ", "u": "ᵤ", "v": "ᵥ", "x": "ₓ",
    ]
    private static let doubleStruck: [Character: String] = [
        "R": "ℝ", "N": "ℕ", "Z": "ℤ", "Q": "ℚ", "C": "ℂ", "E": "𝔼", "P": "ℙ", "F": "𝔽", "1": "𝟙",
    ]
    private static let marks: [String: String] = [
        "bar": "\u{0304}", "overline": "\u{0304}", "hat": "\u{0302}", "widehat": "\u{0302}", "tilde": "\u{0303}", "widetilde": "\u{0303}",
        "vec": "\u{20D7}", "dot": "\u{0307}", "ddot": "\u{0308}", "underline": "\u{0332}",
    ]

    /// The formula as a line of ordinary text: Θ(n²), (pₒ − pₑ)/(1 − pₑ), [1 2; 3 4]. It never has a backslash in it.
    static func plain(_ tex: String) -> String {
        tidy(plain(parse(tex))).replacingOccurrences(of: "\\", with: "")
    }

    private static func tidy(_ text: String) -> String {
        text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"([(\[]) "#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #" ([)\],;])"#, with: "$1", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    private static func plain(_ nodes: [Node]) -> String {
        var text = ""
        for node in nodes {
            switch node {
            case .space: text += " "
            case let .char(character):
                switch character {
                case "-": text += "−"
                case "~": text += " "
                case "'": text += "′"
                case "=", "<", ">": text += " \(character) "
                default: text.append(character)
                }
            case let .symbol(name):
                if let symbol = spaced[name] { text += " \(symbol) " }
                else if let glyph = glyphs[name] { text += glyph }
                else { text += " \(name) " } // \log, \max and anything unknown read as their name
            case let .group(inner): text += plain(inner)
            case let .text(words): text += words
            case let .fraction(top, bottom, binomial):
                let above = tidy(plain(top)), below = tidy(plain(bottom))
                text += binomial ? "C(\(above), \(below))" : "\(bracketed(above))/\(bracketed(below))"
            case let .root(index, inner):
                let degree = index.map { tidy(plain($0)) }
                text += (degree == nil ? "√" : degree == "3" ? "∛" : degree == "4" ? "∜" : script(degree!, raised, mark: "^") + "√") + bracketed(tidy(plain(inner)))
            case let .superscript(inner), let .subscript(inner):
                // A script sits tight against what it belongs to: log₂(n), not log ₂(n).
                while text.hasSuffix(" ") { text.removeLast() }
                if case .superscript = node { text += script(tidy(plain(inner)), raised, mark: "^") } else { text += script(tidy(plain(inner)), lowered, mark: "_") }
            case let .accent(name, inner):
                let body = tidy(plain(inner))
                text += body.count == 1 ? body + (marks[name] ?? "") : "\(name)(\(body))"
            case let .styled(name, inner):
                let body = plain(inner)
                text += name == "mathbb" ? body.map { doubleStruck[$0] ?? String($0) }.joined() : body
            case let .table(environment, rows):
                let lines = rows.map { row in row.map { tidy(plain($0)) }.filter { !$0.isEmpty }.joined(separator: environment.hasSuffix("matrix") ? " " : " ") }
                switch environment {
                case "cases": text += "{ " + lines.joined(separator: "; ")
                case "vmatrix": text += "|" + lines.joined(separator: "; ") + "|"
                case _ where environment.hasSuffix("matrix"): text += "[" + lines.joined(separator: "; ") + "]"
                default: text += lines.joined(separator: "; ")
                }
            }
        }
        return text
    }

    /// A script in Unicode when every character has one, as in n², and behind a mark otherwise, as in d_head.
    private static func script(_ body: String, _ table: [Character: Character], mark: String) -> String {
        let compact = body.replacingOccurrences(of: " ", with: "")
        guard !compact.isEmpty else { return "" }
        if compact.allSatisfy({ table[$0] != nil }) { return String(compact.map { table[$0]! }) }
        return mark + (compact.allSatisfy { $0.isLetter || $0.isNumber } ? compact : "(\(body))")
    }

    /// Parentheses around anything with an operator at its top level, so a/b keeps its meaning on one line.
    private static func bracketed(_ body: String) -> String {
        var depth = 0
        for character in body {
            if "([".contains(character) { depth += 1 }
            if ")]".contains(character) { depth -= 1 }
            if depth == 0, " +−-/=<>×·".contains(character) { return "(\(body))" }
        }
        return body
    }

    // MARK: Spoken

    private static let names: [String: String] = [
        "varepsilon": "epsilon", "varphi": "phi", "vartheta": "theta", "varsigma": "sigma", "ell": "ell",
        "times": "times", "cdot": "times", "div": "divided by", "pm": "plus or minus", "mp": "minus or plus",
        "le": "is less than or equal to", "leq": "is less than or equal to", "ge": "is greater than or equal to", "geq": "is greater than or equal to",
        "ne": "is not equal to", "neq": "is not equal to", "approx": "is approximately", "equiv": "is equivalent to", "sim": "is similar to",
        "simeq": "is roughly equal to", "cong": "is congruent to", "propto": "is proportional to", "ll": "is much less than", "gg": "is much greater than",
        "infty": "infinity", "to": "to", "rightarrow": "to", "longrightarrow": "to", "mapsto": "maps to", "leftarrow": "gets", "longleftarrow": "gets", "gets": "gets",
        "Rightarrow": "implies", "Longrightarrow": "implies", "Leftarrow": "is implied by", "Longleftarrow": "is implied by",
        "iff": "if and only if", "Leftrightarrow": "if and only if", "leftrightarrow": "if and only if",
        "in": "in", "notin": "not in", "subset": "is a subset of", "subseteq": "is a subset of", "supset": "contains", "supseteq": "contains",
        "cup": "union", "cap": "intersection", "setminus": "minus", "emptyset": "the empty set", "forall": "for all", "exists": "there exists",
        "ldots": "dot dot dot", "cdots": "dot dot dot", "vdots": "dot dot dot", "ddots": "dot dot dot",
        "top": "transpose", "lceil": "the ceiling of", "rceil": "", "lfloor": "the floor of", "rfloor": "", "langle": "", "rangle": "",
        "partial": "partial", "nabla": "del", "mid": "given", "vert": "bar", "circ": "composed with", "neg": "not", "lnot": "not",
        "land": "and", "wedge": "and", "lor": "or", "vee": "or", "oplus": "circled plus", "otimes": "circled times", "odot": "circled dot",
        "star": "star", "ast": "star", "bullet": "bullet", "prime": "prime", "degree": "degrees", "hbar": "h bar", "angle": "angle",
        "perp": "is perpendicular to", "parallel": "is parallel to", "lbrace": "the set", "rbrace": "",
        "{": "the set", "}": "", "%": "percent", "$": "dollars", "#": "number", "_": "underscore", "&": "and", "\\": ";",
        "quad": "", "qquad": "", ",": "", ";": "", ">": "", " ": "", "!": "",
        "ln": "natural log", "sin": "sine", "cos": "cosine", "tan": "tangent", "lim": "the limit", "det": "the determinant of",
        "Pr": "the probability", "sum": "the sum", "prod": "the product", "int": "the integral",
    ]
    /// Named functions, which are followed by "of" when a parenthesis opens after them.
    private static let functions: Set<String> = [
        "log", "ln", "lg", "exp", "max", "min", "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "arcsin", "arccos", "arctan",
        "lim", "det", "gcd", "Pr", "arg", "sup", "inf", "dim", "ker", "deg", "sigma", "phi", "varphi", "psi",
    ]

    /// The formula as a sentence for VoiceOver: "Theta of n squared", "the sum from i equals 1 to n of i".
    static func spoken(_ tex: String) -> String {
        clean(spoken(parse(tex)))
    }

    private static func clean(_ text: String) -> String {
        text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"([(\[]) "#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #" ([)\],;])"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"[,;]+([,;])"#, with: "$1", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: " ,;"))
            .replacingOccurrences(of: "\\", with: "")
    }

    private static func spoken(_ all: [Node]) -> String {
        let nodes = all.filter { if case .space = $0 { return false } else { return true } }
        var words: [String] = []
        var parentheses: [Bool] = [] // true for one that opened after a function, which is read as "of"
        var digits = false // the last word is a number still being read
        var operand = false // something a minus sign can subtract from
        var insideBars = false, insideNorm = false
        let bars = nodes.filter { if case .char("|") = $0 { return true } else { return false } }.count
        var index = 0

        func comma() {
            if let last = words.last, !last.isEmpty, !last.hasSuffix(","), !last.hasSuffix(";") { words[words.count - 1] = last + "," }
        }
        /// The subscript and superscript that follow, in either order, for a sum's limits or a log's base.
        func scripts() -> (lower: [Node]?, upper: [Node]?) {
            var lower: [Node]?, upper: [Node]?
            while index < nodes.count {
                if case let .subscript(inner) = nodes[index], lower == nil { lower = inner }
                else if case let .superscript(inner) = nodes[index], upper == nil { upper = inner }
                else { break }
                index += 1
            }
            return (lower, upper)
        }

        while index < nodes.count {
            let node = nodes[index]
            index += 1
            var wasDigit = false
            var isOperand = true
            switch node {
            case .space: break
            case let .char(character):
                switch character {
                case _ where character.isNumber, "." where digits:
                    if digits, !words.isEmpty { words[words.count - 1].append(character) } else { words.append(String(character)) }
                    wasDigit = true
                case "(":
                    let called = isFunction(nodes, before: index - 1)
                    parentheses.append(called)
                    words.append(called ? "of" : "(")
                    isOperand = false
                case ")":
                    if parentheses.popLast() == true { if index < nodes.count { comma() } } else { words.append(")") }
                case ",", ";", ":": comma(); isOperand = false
                case "=": words.append("equals"); isOperand = false
                case "+": words.append("plus"); isOperand = false
                case "-": words.append(operand ? "minus" : "negative"); isOperand = false
                case "<": words.append("is less than"); isOperand = false
                case ">": words.append("is greater than"); isOperand = false
                case "/": words.append("over"); isOperand = false
                case "*": words.append("times"); isOperand = false
                case "!": words.append("factorial")
                case "'": words.append("prime")
                case "|":
                    if bars % 2 == 0 {
                        insideBars.toggle()
                        if insideBars { words.append("the absolute value of"); isOperand = false } else if index < nodes.count { comma() }
                    } else {
                        words.append("given")
                        isOperand = false
                    }
                default: words.append(String(character))
                }
            case let .symbol(name):
                switch name {
                case "sum", "prod", "int":
                    let limits = scripts()
                    words.append(names[name]!)
                    if let lower = limits.lower { words.append("from " + spoken(lower)) }
                    if let upper = limits.upper { words.append("to " + spoken(upper)) }
                    words.append("of")
                    isOperand = false
                case "lim":
                    let limits = scripts()
                    words.append("the limit")
                    if let lower = limits.lower { words.append("as " + spoken(lower)) }
                    words.append("of")
                    isOperand = false
                case "log", "lg":
                    let limits = scripts()
                    words.append("log")
                    if let lower = limits.lower { words.append("base " + spoken(lower)) }
                    if let upper = limits.upper { words.append(power(upper)) }
                case "max", "min", "argmax", "argmin", "sup", "inf":
                    let limits = scripts()
                    words.append(name)
                    if let lower = limits.lower { words.append("over " + spoken(lower) + ",") }
                case "|":
                    insideNorm.toggle()
                    if insideNorm { words.append("the norm of"); isOperand = false } else if index < nodes.count { comma() }
                case "\\": comma()
                default:
                    words.append(names[name] ?? name)
                    isOperand = spaced[name] == nil
                }
            case let .group(inner): words.append(spoken(inner))
            case let .text(text): words.append(text.trimmingCharacters(in: .whitespaces))
            case let .fraction(top, bottom, binomial):
                if binomial { words.append(spoken(top) + " choose " + spoken(bottom)) }
                else if isSimple(top), isSimple(bottom) { words.append(spoken(top) + " over " + spoken(bottom)) }
                else {
                    words.append("the fraction " + spoken(top) + ", over " + spoken(bottom))
                    if index < nodes.count { comma() }
                }
            case let .root(degree, inner):
                let kind = degree.map { tidy(plain($0)) }
                words.append((kind == nil ? "the square root of " : kind == "3" ? "the cube root of " : "the \(spoken(degree!)) root of ") + spoken(inner))
                if !isSimple(inner), index < nodes.count { comma() }
            case let .superscript(inner): words.append(power(inner))
            case let .subscript(inner):
                // A subscript of three letters or more is a word, as in d_head.
                let letters = inner.compactMap { node -> Character? in if case let .char(character) = node, character.isLetter { return character } else { return nil } }
                words.append("sub " + (letters.count == inner.count && letters.count > 2 ? String(letters) : spoken(inner)))
            case let .accent(name, inner):
                let body = spoken(inner)
                switch name {
                case "bar", "overline": words.append(body + " bar")
                case "hat", "widehat": words.append(body + " hat")
                case "tilde", "widetilde": words.append(body + " tilde")
                case "vec": words.append("vector " + body)
                case "dot": words.append(body + " dot")
                case "ddot": words.append(body + " double dot")
                default: words.append(body)
                }
            case let .styled(_, inner): words.append(spoken(inner))
            case let .table(environment, rows):
                let read = rows.map { row in row.map { spoken($0) }.filter { !$0.isEmpty } }
                if environment.hasSuffix("matrix") {
                    let lead = environment == "vmatrix" ? "the determinant of the" : "the"
                    words.append("\(lead) \(rows.count) by \(rows.map(\.count).max() ?? 0) matrix,")
                    words.append(read.enumerated().map { "row \($0.offset + 1): " + $0.element.joined(separator: ", ") }.joined(separator: "; "))
                } else {
                    if environment == "cases" { words.append("one of these cases:") }
                    words.append(read.map { $0.joined(separator: " ") }.joined(separator: "; "))
                }
                if index < nodes.count { comma() }
            }
            digits = wasDigit
            operand = isOperand
        }
        return words.filter { !$0.isEmpty }.joined(separator: " ")
    }

    private static func power(_ inner: [Node]) -> String {
        switch tidy(plain(inner)) {
        case "2": return "squared"
        case "3": return "cubed"
        case "⊤", "T": return "transpose"
        case "′": return "prime"
        case "∘", "°": return "degrees"
        case "−1": return "to the power negative 1"
        default: return "to the power " + spoken(inner)
        }
    }

    /// One thing, such as a number, a letter or a name, that needs no pause around it when read.
    private static func isSimple(_ nodes: [Node]) -> Bool {
        let real = nodes.filter { if case .space = $0 { return false } else { return true } }
        if real.count == 1 { if case .char = real[0] { return true }; if case .symbol = real[0] { return true }; if case .text = real[0] { return true } }
        return real.allSatisfy { if case let .char(character) = $0 { return character.isNumber } else { return false } }
    }

    /// Whether the parenthesis at `index` opens after a function: T(n), \Theta(n), f_1(x), \log_2(n), \mathrm{softmax}(x).
    private static func isFunction(_ nodes: [Node], before index: Int) -> Bool {
        var at = index - 1
        while at >= 0 {
            switch nodes[at] {
            case .subscript, .superscript: at -= 1
            case let .char(character): return character.isLetter && (character.isUppercase || "fgh".contains(character))
            case let .symbol(name): return functions.contains(name) || (glyphs[name] != nil && name.first?.isUppercase == true && name.first?.isLetter == true)
            case .text, .styled: return true
            default: return false
            }
        }
        return false
    }
}

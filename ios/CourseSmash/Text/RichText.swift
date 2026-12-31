import SwiftMath
import SwiftUI
import UIKit

/// Text the models wrote. Paired markdown markers are dropped and LaTeX inside \( \) or \[ \] is typeset,
/// the same rules as `plainText` and `rich` in the web app.
///
/// A formula in \( \) sits in the line, and a long one is cut at its relations and operators so the line can wrap.
/// A formula in \[ \] gets a block of its own, centred, which shrinks to fit and then scrolls sideways.
struct RichText: View {
    let source: String
    var style: TypeStyle = .body
    /// The type size at the learner's text size, so formulas grow with the words around them.
    @ScaledMetric private var size: CGFloat

    init(_ source: String, style: TypeStyle = .body) {
        self.source = source
        self.style = style
        _size = ScaledMetric(wrappedValue: style.size, relativeTo: style.relativeTo)
    }

    var body: some View {
        let blocks = RichText.blocks(of: source, size: size)
        let spoken = Text(RichText.spoken(source))
        if blocks.count == 1, case let .line(parts) = blocks[0] {
            RichText.text(parts).type(style).accessibilityLabel(spoken)
        } else {
            VStack(alignment: .leading, spacing: size * 0.55) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                    switch block {
                    case let .line(parts): RichText.text(parts).type(style).frame(maxWidth: .infinity, alignment: .leading)
                    case let .formula(formula): MathBlock(formula: formula)
                    case let .words(words): Text(words).type(style).multilineTextAlignment(.center).frame(maxWidth: .infinity)
                    }
                }
            }
            // One thing to VoiceOver and to tests, as the single line is.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(spoken)
            .accessibilityAddTraits(.isStaticText)
        }
    }

    // MARK: Reading the source

    enum Piece: Equatable {
        case text(String)
        case math(String, display: Bool)
    }

    /// Only paired markers go, so code like "2 ** 3" survives.
    static func plain(_ text: String) -> String {
        text.replacingOccurrences(of: #"\*\*(\S(?:.*?\S)?)\*\*"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"`([^`\n]+)`"#, with: "$1", options: .regularExpression)
    }

    private static let math = try! NSRegularExpression(pattern: #"\\\((.+?)\\\)|\\\[([\s\S]+?)\\\]"#)

    static func pieces(of source: String) -> [Piece] {
        let whole = source as NSString
        var pieces: [Piece] = []
        var last = 0
        for match in math.matches(in: source, range: NSRange(location: 0, length: whole.length)) {
            if match.range.location > last { pieces.append(.text(plain(whole.substring(with: NSRange(location: last, length: match.range.location - last))))) }
            let display = match.range(at: 2).location != NSNotFound
            pieces.append(.math(whole.substring(with: match.range(at: display ? 2 : 1)), display: display))
            last = match.range.location + match.range.length
        }
        if last < whole.length { pieces.append(.text(plain(whole.substring(from: last)))) }
        return pieces
    }

    /// What VoiceOver reads: the words as they are, and each formula as a sentence, never as LaTeX.
    static func spoken(_ source: String) -> String {
        pieces(of: source).map { piece in
            switch piece {
            case let .text(text): return text
            case let .math(tex, display): return display ? " \(MathTeX.spoken(tex)). " : MathTeX.spoken(tex)
            }
        }
        .joined()
        .replacingOccurrences(of: #"[ \t]+"#, with: " ", options: .regularExpression)
        .trimmingCharacters(in: .whitespaces)
    }

    /// The option is a formula and nothing else, so it is set as one, level with its letter.
    static func isFormula(_ source: String) -> Bool {
        let pieces = pieces(of: source.trimmingCharacters(in: .whitespacesAndNewlines))
        if pieces.count == 1, case .math = pieces[0] { return true }
        return false
    }

    // MARK: Layout

    enum Part {
        case text(String)
        case math(MathRenderer.Formula)
        /// Where a long formula was cut: a space the line may wrap at.
        case gap
    }

    enum Block {
        case line([Part])
        case formula(MathRenderer.Formula)
        /// A display formula that could not be typeset, as plain text.
        case words(String)
    }

    /// A formula wider than this many times the type size is cut into pieces the line can wrap between.
    static let longFormula: CGFloat = 10
    /// The narrowest line a formula has to fit: an option on a small phone. A piece that can't be cut and is wider
    /// than this leaves the line for a block of its own, which shrinks and scrolls.
    static let narrowestLine: CGFloat = 210

    @MainActor
    static func blocks(of source: String, size: CGFloat) -> [Block] {
        var blocks: [Block] = []
        var line: [Part] = []
        var afterBlock = false

        func endLine() {
            if case let .text(text)? = line.last {
                let trimmed = text.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
                line[line.count - 1] = .text(trimmed)
                if trimmed.isEmpty { line.removeLast() }
            }
            if !line.isEmpty { blocks.append(.line(line)) }
            line = []
            afterBlock = true
        }

        for piece in pieces(of: source) {
            switch piece {
            case let .text(text):
                let text = afterBlock ? text.replacingOccurrences(of: #"^\s+"#, with: "", options: .regularExpression) : text
                if !text.isEmpty { line.append(.text(text)) }
                afterBlock = false
            case let .math(tex, display: true):
                endLine()
                if let formula = MathRenderer.shared.formula(tex: tex, display: true, size: size) { blocks.append(.formula(formula)) }
                else { blocks.append(.words(MathTeX.plain(tex))) }
            case let .math(tex, display: false):
                guard let whole = MathRenderer.shared.formula(tex: tex, display: false, size: size) else {
                    line.append(.text(MathTeX.plain(tex)))
                    afterBlock = false
                    continue
                }
                let parts = whole.size.width > longFormula * size ? cut(tex, size: size) : [whole]
                if parts.contains(where: { $0.size.width > narrowestLine }) {
                    endLine()
                    blocks.append(.formula(whole))
                } else {
                    for (index, part) in parts.enumerated() {
                        if index > 0 { line.append(.gap) }
                        line.append(.math(part))
                    }
                    afterBlock = false
                }
            }
        }
        if !line.isEmpty { blocks.append(.line(line)) }
        return blocks.isEmpty ? [.line([])] : blocks
    }

    /// A long formula as pieces a line can wrap between. It is cut outside parentheses first, and a piece that is
    /// still long is cut inside them too. If any piece can't be typeset the formula stays whole.
    @MainActor
    private static func cut(_ tex: String, size: CGFloat) -> [MathRenderer.Formula] {
        let renderer = MathRenderer.shared
        guard let whole = renderer.formula(tex: tex, display: false, size: size) else { return [] }
        var parts: [MathRenderer.Formula] = []
        for piece in MathTeX.pieces(MathTeX.prepare(tex)) {
            guard let formula = renderer.formula(tex: piece, display: false, size: size) else { return [whole] }
            if formula.size.width <= longFormula * size { parts.append(formula); continue }
            for smaller in MathTeX.pieces(piece, keepParentheses: false) {
                guard let formula = renderer.formula(tex: smaller, display: false, size: size) else { return [whole] }
                parts.append(formula)
            }
        }
        return parts
    }

    private static func text(_ parts: [Part]) -> Text {
        parts.reduce(Text("")) { text, part in
            switch part {
            case let .text(string): return text + Text(string)
            // The image hangs below the baseline by the formula's descent, so its own baseline meets the text's.
            case let .math(formula): return text + Text(Image(uiImage: formula.image).renderingMode(.template)).baselineOffset(-formula.descent)
            // A four-per-em space, about the space print puts around an operator, and a place to wrap.
            case .gap: return text + Text("\u{2005}")
            }
        }
    }
}

/// A formula on a line of its own, centred. It shrinks to fit the width, down to 70%, and scrolls sideways beyond that.
private struct MathBlock: View {
    let formula: MathRenderer.Formula

    var body: some View {
        ShrinkToFit(natural: formula.size) {
            GeometryReader { box in
                ScrollView(.horizontal) {
                    Image(uiImage: formula.image)
                        .renderingMode(.template)
                        .resizable()
                        .interpolation(.high)
                        .frame(width: formula.size.width * box.size.height / formula.size.height, height: box.size.height)
                }
                .scrollIndicators(.hidden)
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            }
        }
        .frame(maxWidth: .infinity)
    }
}

/// Gives its one child the natural size scaled to the width on offer, and never below `floor`. At the floor the
/// child gets the width there is, and scrolls.
private struct ShrinkToFit: Layout {
    let natural: CGSize
    var floor: CGFloat = 0.7

    private func scale(for width: CGFloat?) -> CGFloat {
        guard let width, width.isFinite, natural.width > 0 else { return 1 }
        return min(1, max(floor, width / natural.width))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let scale = scale(for: proposal.width)
        return CGSize(width: min(natural.width * scale, proposal.width ?? .infinity), height: natural.height * scale)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/// Typesets LaTeX into an image that sits on the text baseline. It returns nil for a formula SwiftMath can't set,
/// and the caller shows `MathTeX.plain` in its place.
@MainActor
final class MathRenderer {
    static let shared = MathRenderer()

    struct Formula {
        let image: UIImage
        let size: CGSize
        let descent: CGFloat
    }

    private var cache: [String: Formula?] = [:]

    func formula(tex: String, display: Bool, size: CGFloat) -> Formula? {
        let key = "\(display)|\(size)|\(tex)"
        if let cached = cache[key] { return cached }
        let formula = render(tex: MathTeX.prepare(tex), display: display, size: size)
        cache[key] = formula
        return formula
    }

    private func render(tex: String, display: Bool, size: CGFloat) -> Formula? {
        guard !tex.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let label = MTMathUILabel()
        label.fontSize = size * 1.05
        label.labelMode = display ? .display : .text
        label.textAlignment = .left
        label.textColor = .black
        label.latex = tex
        let fitted = label.intrinsicContentSize
        guard label.error == nil, fitted.width > 0, fitted.height > 0, fitted.width < 4000 else { return nil }
        label.frame = CGRect(origin: .zero, size: fitted)
        label.layoutIfNeeded()
        guard let line = label.displayList else { return nil }
        let image = UIGraphicsImageRenderer(size: fitted).image { renderer in
            let context = renderer.cgContext
            context.translateBy(x: 0, y: fitted.height)
            context.scaleBy(x: 1, y: -1)
            line.draw(context)
        }
        return Formula(image: image, size: fitted, descent: line.descent)
    }
}

import Foundation

/// A mail's own stylesheet, confined to the mail.
///
/// A mail's `<style>` was written for a page of its own: `body{min-width:600px}`,
/// `table{width:600px}`, `h1{font-size:32px}`. Dropped into the reader as they
/// are, those rules reach the whole page. Here every selector is put under the
/// mail's own box (`.m0 table`), and what was aimed at the page itself
/// (`html`, `body`, `:root`) is aimed at that box instead, the way web mail
/// clients have always embedded mail. `@media` and `@supports` blocks are kept
/// and scoped in turn; `@font-face`, `@keyframes` and `@page` are kept as they
/// are, since they name no elements. (A face named like one of the reader's own
/// is not: it would redraw the sender's name.) `@import` and any other at-rule
/// are dropped. The Android app's `MailCss`, rule for rule.
///
/// A rule is only written back when it is whole by itself — every string,
/// bracket and `url(` in it ends inside it, read the way a browser reads them
/// (`Scan`) — so where one rule ends is the same place for the web view as it
/// was here, and no part of a mail's stylesheet is ever read without its box in
/// front. A rule with another inside it (nesting) goes, since the inner one
/// would name elements of its own.
enum MailCss {
    typealias Units = [UInt16]

    /// At-rules whose blocks hold more rules, which are scoped in turn.
    private static let grouping: Set<String> = ["media", "supports", "container", "layer", "document", "-moz-document"]

    /// At-rules kept as written: their blocks are descriptors, not selectors.
    private static let verbatim: Set<String> = [
        "font-face", "keyframes", "-webkit-keyframes", "-moz-keyframes", "page",
        "font-feature-values", "counter-style", "property",
    ]

    /// `@media` inside `@media` inside … goes no deeper than any mail needs.
    private static let maximumDepth = 6

    /// `<!--` and `-->` around a whole stylesheet, from mail built for clients that showed it as text.
    private static let cdoCdc = try! NSRegularExpression(pattern: "<!--|-->")
    /// A leading `html`/`:root` or `body`, alone or with something stuck to it (`body.x`, `body[yahoo]`).
    private static let root = try! NSRegularExpression(pattern: "^(?:html|:root)(?=$|[\\s>+~.#\\[:])", options: .caseInsensitive)
    private static let body = try! NSRegularExpression(pattern: "^body(?=$|[\\s>+~.#\\[:])", options: .caseInsensitive)
    private static let fontFamily = try! NSRegularExpression(pattern: "font-family\\s*:([^;]*)", options: .caseInsensitive)
    private static let fixedWidth = try! NSRegularExpression(
        pattern: "(^|[;\\s])(min-width|width)\\s*:\\s*(\\d+(?:\\.\\d+)?)px(\\s*!\\s*important)?(?=\\s*(?:;|$))", options: .caseInsensitive
    )
    private static let readerFaces = Set(EmailReader.faces.split(separator: ",").map { faceName(String($0)) })

    /// A rule's declarations with a desktop column's width let go of. Only
    /// whole declarations go: nothing left behind may join what stood after.
    private static func fluid(_ declarations: String) -> String {
        fixedWidth.replace(in: declarations) { d in
            if d[2].lowercased() == "min-width" { return d[1] }
            if (Double(d[3]) ?? 0) >= MailWidths.widePixels { return "\(d[1])width:100%\(d[4])" }
            return d[0]
        }
    }

    /// `css` with every rule applying inside `.scope` only.
    static func scope(_ css: String, scope: String) -> String {
        // Put as the web view will read it before anything is decided: `</`
        // never stands in a style element, and a NUL is no character.
        let read = css.replacingOccurrences(of: "</", with: "<\\/", options: .literal)
            .replacingOccurrences(of: "\0", with: "\u{FFFD}", options: .literal)
        let text = Units(cdoCdc.replace(in: withoutComments(read)) { _ in " " }.utf16)
        var out = ""
        rules(text, 0, text.count, ".\(scope)", &out, depth: 0)
        return out
    }

    private static func withoutComments(_ css: String) -> String {
        let text = Units(css.utf16)
        var out = Units()
        out.reserveCapacity(text.count)
        var i = 0
        while i < text.count {
            guard text[i] == MailHtml.slash, MailHtml.unit(text, i + 1) == star else {
                out.append(text[i])
                i += 1
                continue
            }
            out.append(0x20)
            i += 2
            while i < text.count, !(text[i] == star && MailHtml.unit(text, i + 1) == MailHtml.slash) { i += 1 }
            i += 2
        }
        return String(decoding: out, as: UTF16.self)
    }

    /// The rules of `css` between `from` and `to`, scoped, onto `out`.
    private static func rules(_ css: Units, _ from: Int, _ to: Int, _ scope: String, _ out: inout String, depth: Int) {
        var i = from
        while i < to {
            if isBlank(css[i]) || css[i] == semicolon || isCloser(css[i]) {
                i += 1
                continue
            }
            var head = Scan(css: css, to: to)
            let stop = head.prelude(i)
            guard stop < to else { return }
            if css[stop] == semicolon {
                // A statement: @import, @charset, @namespace — none kept.
                i = stop + 1
                continue
            }
            let prelude = string(css, i, stop).trimmingCharacters(in: .whitespacesAndNewlines)
            var block = Scan(css: css, to: to)
            i = block.block(stop)
            // A sheet that ends inside its last rule: the rule ends with it.
            let close = block.closed ? i - 1 : to
            guard head.whole, !endsInEscape(prelude) else { continue }
            if prelude.utf16.first == at {
                let name = String(prelude.unicodeScalars.dropFirst().prefix { ($0.isASCII && $0.properties.isAlphabetic) || ("0"..."9").contains($0) || $0 == "-" })
                    .lowercased()
                if grouping.contains(name), depth < maximumDepth {
                    out += prelude + "{"
                    rules(css, stop + 1, close, scope, &out, depth: depth + 1)
                    out += "}"
                } else if verbatim.contains(name), block.whole {
                    let descriptors = string(css, stop + 1, close)
                    if name == "font-face", isReaderFace(descriptors) { continue }
                    out += prelude + "{" + descriptors + "}"
                }
            } else if block.whole, !block.nested {
                let scoped = selectors(prelude, scope: scope)
                if !scoped.isEmpty { out += scoped + "{" + fluid(string(css, stop + 1, close)) + "}" }
            }
        }
    }

    /// Whether the last character of `prelude` would escape the `{` written
    /// after it: what it escaped was a blank (`x\ {`), trimmed off.
    private static func endsInEscape(_ prelude: String) -> Bool {
        !prelude.utf16.reversed().prefix { $0 == backslash }.count.isMultiple(of: 2)
    }

    /// Whether an `@font-face` takes a name the reader's own lines are drawn
    /// in. An escaped one is not read, so it goes too.
    private static func isReaderFace(_ descriptors: String) -> Bool {
        if descriptors.utf16.contains(backslash) { return true }
        let ns = descriptors as NSString
        return fontFamily.matches(in: descriptors, range: NSRange(location: 0, length: ns.length))
            .contains { readerFaces.contains(faceName(ns.substring(with: $0.range(at: 1)))) }
    }

    private static func faceName(_ written: String) -> String {
        written.unicodeScalars.filter { $0 != "\"" && $0 != "'" }.map(String.init).joined()
            .split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }

    /// Every selector of a list, scoped; one that would point beside the box is left out.
    static func selectors(_ list: String, scope: String) -> String {
        split(Units(list.utf16)).compactMap { one($0.trimmingCharacters(in: .whitespacesAndNewlines), scope: scope) }.joined(separator: ",")
    }

    private static func one(_ selector: String, scope: String) -> String? {
        if endsInEscape(selector) { return nil }
        var rest = selector
        if starts(root, rest) {
            rest = afterCompound(rest).trimmingCharacters(in: .whitespacesAndNewlines)
            if rest.utf16.first == MailHtml.greaterThan {
                rest = String(rest.unicodeScalars.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        if rest.isEmpty { return scope }
        if isBeside(rest) { return nil }
        guard starts(body, rest) else { return "\(scope) \(rest)" }
        let inside = afterCompound(rest)
        return isBeside(inside.trimmingCharacters(in: .whitespacesAndNewlines)) ? nil : scope + inside
    }

    private static func starts(_ pattern: NSRegularExpression, _ text: String) -> Bool {
        pattern.firstMatch(in: text, options: .anchored, range: NSRange(location: 0, length: (text as NSString).length)) != nil
    }

    private static func isBeside(_ selector: String) -> Bool { selector.utf16.first == tilde || selector.utf16.first == plus }

    /// What follows the first compound of `selector` (`body.x[y="z"]:not(.a .b)`).
    private static func afterCompound(_ selector: String) -> String {
        let text = Units(selector.utf16)
        var scan = Scan(css: text, to: text.count)
        var i = 0
        while i < text.count, !isBlank(text[i]), text[i] != MailHtml.greaterThan, text[i] != plus, text[i] != tilde { i = scan.value(i) }
        return string(text, i, text.count)
    }

    /// A selector list split on its top-level commas.
    private static func split(_ list: Units) -> [String] {
        var parts: [String] = []
        var scan = Scan(css: list, to: list.count)
        var start = 0
        var i = 0
        while i < list.count {
            if list[i] == comma {
                parts.append(string(list, start, i))
                i += 1
                start = i
            } else {
                i = scan.value(i)
            }
        }
        parts.append(string(list, start, list.count))
        return parts.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    // MARK: Code units

    private static let star: UInt16 = 0x2A
    private static let semicolon: UInt16 = 0x3B
    private static let comma: UInt16 = 0x2C
    private static let at: UInt16 = 0x40
    private static let hash: UInt16 = 0x23
    private static let tilde: UInt16 = 0x7E
    private static let plus: UInt16 = 0x2B
    private static let backslash: UInt16 = 0x5C
    private static let round: UInt16 = 0x28
    private static let square: UInt16 = 0x5B
    private static let curly: UInt16 = 0x7B

    private static func string(_ css: Units, _ from: Int, _ to: Int) -> String {
        from < to ? String(decoding: css[from..<to], as: UTF16.self) : ""
    }

    /// A blank as CSS counts them: a no-break space is part of a name.
    private static func isBlank(_ c: UInt16) -> Bool { c == 0x20 || c == 0x09 || isNewline(c) }
    private static func isNewline(_ c: UInt16) -> Bool { c == 0x0A || c == 0x0D || c == 0x0C }
    private static func isHex(_ c: UInt16) -> Bool {
        (0x30...0x39).contains(c) || (0x61...0x66).contains(c) || (0x41...0x46).contains(c)
    }
    private static func isOpener(_ c: UInt16) -> Bool { c == round || c == square || c == curly }
    private static func isCloser(_ c: UInt16) -> Bool { c == 0x29 || c == 0x5D || c == 0x7D }

    /// Steps over `css` (up to `to`) by whole values, as CSS syntax defines
    /// them: a string, an escape, an unquoted `url(…)`, a bracket with all it
    /// holds. `whole` turns false on anything that does not end where it should.
    private struct Scan {
        let css: Units
        let to: Int
        private(set) var whole = true
        /// The block stepped over last had its closing bracket.
        private(set) var closed = true
        /// …and a `{` inside it.
        private(set) var nested = false

        init(css: Units, to: Int) {
            self.css = css
            self.to = to
        }

        /// The `{` or `;` that ends the prelude starting at `from`, or `to`.
        mutating func prelude(_ from: Int) -> Int {
            var i = from
            while i < to, css[i] != curly, css[i] != semicolon {
                if isCloser(css[i]) { whole = false }
                i = value(i)
            }
            return i
        }

        /// Just past the value at `i`.
        mutating func value(_ i: Int) -> Int { css[i] == round || css[i] == square || css[i] == curly ? block(i) : token(i) }

        /// Just past the bracket that closes the one at `open`; `to` when none does.
        mutating func block(_ open: Int) -> Int {
            var expected = [closer(of: css[open])]
            var i = open + 1
            while i < to {
                let c = css[i]
                if isOpener(c) {
                    if c == curly { nested = true }
                    expected.append(closer(of: c))
                    i += 1
                } else if isCloser(c) {
                    i += 1
                    if c == expected.last {
                        expected.removeLast()
                        if expected.isEmpty { return i }
                    } else {
                        whole = false
                    }
                } else {
                    i = token(i)
                }
            }
            closed = false
            // Only the outer block may be left open: closing it is all it takes.
            if expected.count > 1 || css[open] != curly { whole = false }
            return to
        }

        private func closer(of open: UInt16) -> UInt16 { open == round ? 0x29 : open == square ? 0x5D : 0x7D }

        private mutating func token(_ start: Int) -> Int {
            let c = css[start]
            if c == MailHtml.doubleQuote || c == MailHtml.singleQuote { return string(start) }
            if c == hash || c == at {
                let end = name(start + 1)
                // `#url(` is not a url: too odd to tell apart, and no mail needs it.
                if isURL(start + 1, end) { whole = false }
                return end
            }
            if c == backslash, !isEscape(start) {
                whole = false
                return start + 1
            }
            let end = name(start)
            if end == start { return start + 1 }
            return isURL(start, end) ? url(end) : end
        }

        private func isEscape(_ i: Int) -> Bool { css[i] == backslash && i + 1 < to && !isNewline(css[i + 1]) }

        /// Just past the escape at `i`; one written in hex takes a blank after it along.
        private func escape(_ i: Int) -> Int {
            var end = i + 1
            while end < to, end <= i + 6, MailCss.isHex(css[end]) { end += 1 }
            if end == i + 1 { return i + 2 }
            if end + 1 < to, css[end] == 0x0D, css[end + 1] == 0x0A { return end + 2 }
            return end < to && isBlank(css[end]) ? end + 1 : end
        }

        /// The end of the run of name characters at `start`.
        private mutating func name(_ start: Int) -> Int {
            var i = start
            var plain = true
            while i < to {
                let c = css[i]
                if MailHtml.isLetter(c) || (0x30...0x39).contains(c) || c == MailHtml.dash || c == 0x5F {
                    i += 1
                } else if c >= 0x80 || c == 0 {
                    plain = false
                    i += 1
                } else if isEscape(i) {
                    plain = false
                    i = escape(i)
                } else {
                    break
                }
            }
            // A function's name spelled in escapes could be `url`.
            if !plain, i < to, css[i] == round { whole = false }
            return i
        }

        private func isURL(_ start: Int, _ end: Int) -> Bool {
            end - start == 3 && end < to && css[end] == round && MailHtml.lowercased(css[start..<end]) == "url"
        }

        /// An unquoted address reads to its `)` whatever it holds; a quoted one is a function like any other.
        private mutating func url(_ open: Int) -> Int {
            var i = open + 1
            while i < to, isBlank(css[i]) { i += 1 }
            if i < to, css[i] == MailHtml.doubleQuote || css[i] == MailHtml.singleQuote { return open }
            while i < to {
                if css[i] == 0x29 { return i + 1 }
                i += isEscape(i) ? 2 : 1
            }
            whole = false
            return to
        }

        private mutating func string(_ start: Int) -> Int {
            var i = start + 1
            while i < to {
                if css[i] == css[start] { return i + 1 }
                if css[i] == backslash {
                    i += 2
                } else if isNewline(css[i]) {
                    whole = false
                    return i
                } else {
                    i += 1
                }
            }
            whole = false
            return to
        }
    }
}

import Foundation

/// A mail's own HTML, read once from start to end and written out again.
///
/// The mail is taken apart the way a browser takes it apart — tags,
/// attributes, comments, text, the elements whose text is not markup — and
/// only what is on the list of drawing elements is written back, each tag in
/// one plain form. So what the web view reads is exactly what was decided
/// here: a tag cannot appear out of the pieces of a removed one, and a `<` in
/// the text stays text. The Android app's `MailHtml`, rule for rule.
///
/// The work grows with the length of the mail and no faster, whatever the mail
/// holds: each closing tag is looked for once, and a name that has none left is
/// not looked for again.
///
/// Read as UTF-16 code units, as a browser reads it, and never as Swift's
/// characters: some letters join the `<` or the quote beside them into one
/// character, and a tag would be passed over.
enum MailHtml {
    typealias Units = [UInt16]

    /// What a mail is drawn with. Any other tag goes, and its content stays.
    private static let kept: Set<String> = [
        "a", "abbr", "acronym", "address", "area", "article", "aside", "b", "bdi", "bdo", "big", "blockquote", "br",
        "caption", "center", "cite", "code", "col", "colgroup", "data", "dd", "del", "details", "dfn", "dir", "div",
        "dl", "dt", "em", "fieldset", "figcaption", "figure", "font", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
        "header", "hgroup", "hr", "i", "img", "ins", "kbd", "label", "legend", "li", "main", "map", "mark", "menu",
        "nav", "nobr", "ol", "p", "picture", "pre", "q", "rb", "rp", "rt", "rtc", "ruby", "s", "samp", "section",
        "small", "source", "span", "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot",
        "th", "thead", "time", "tr", "tt", "u", "ul", "var", "wbr",
    ]

    /// Elements with no end tag.
    private static let void: Set<String> = ["area", "br", "col", "hr", "img", "source", "wbr"]

    /// Elements that go together with everything inside them.
    private static let withContent: Set<String> = [
        "script", "iframe", "frameset", "object", "applet", "noembed", "noframes", "textarea", "select", "template",
        "title", "svg", "math",
    ]

    private static let urlAttributes: Set<String> = ["href", "src", "background", "poster", "srcset", "longdesc", "cite", "xlink:href"]
    /// `popover` among them: the browser draws one above the whole page, out of the mail's box.
    private static let droppedAttributes: Set<String> = ["srcdoc", "action", "formaction", "ping", "http-equiv", "popover"]
    private static let scriptURLs = ["javascript:", "vbscript:", "data:text/html"]

    private struct Attribute {
        let name: String
        let value: Range<Int>?
    }

    private struct Tag {
        let name: String
        let attributes: [Attribute]
        let end: Int
    }

    /// `html` as it may stand in the mail's box: its stylesheets confined to
    /// `scope` (`MailCss`), its desktop widths let go of (`MailWidths`), its
    /// inline pictures (`cid:`) pointed at `inline`'s URL for them. Every table
    /// it opens is closed again, which is what the box's own end tag relies on
    /// (`EmailReader`).
    static func clean(_ html: String, scope: String, inline: [String: String]) -> String {
        let text = Units(html.utf16)
        var out = Units()
        out.reserveCapacity(text.count + 256)
        var open: [String: Int] = [:]
        var unclosed = Set<String>()
        var i = 0
        while i < text.count {
            guard let lt = find(lessThan, in: text, from: i) else {
                out += text[i...]
                break
            }
            out += text[i..<lt]
            let next = unit(text, lt + 1)
            if next == bang || next == question {
                i = endOfComment(text, lt)
                continue
            }
            let closing = next == slash
            let name = lt + (closing ? 2 : 1)
            guard let first = unit(text, name), isLetter(first) else {
                if closing, unit(text, name) != nil {
                    // `</>` is nothing, and `</3` a comment, to a browser.
                    i = find(greaterThan, in: text, from: name).map { $0 + 1 } ?? text.count
                } else {
                    out += "&lt;".utf16
                    i = lt + 1
                }
                continue
            }
            // A tag the mail ends in the middle of is no tag at all.
            guard let tag = readTag(text, at: name) else { break }
            i = tag.end
            if closing {
                end(tag.name, &open, &out)
            } else if tag.name == "style" {
                // A stylesheet with no end would take the rest of the mail as
                // CSS: the mail is cut there.
                guard let stop = closingTag(text, "style", from: i) else { break }
                out += "<style>".utf16
                out += MailCss.scope(String(decoding: text[i..<stop], as: UTF16.self), scope: scope).utf16
                out += "</style>".utf16
                i = readTag(text, at: stop + 2)?.end ?? text.count
            } else if withContent.contains(tag.name), !unclosed.contains(tag.name) {
                if let stop = closingTag(text, tag.name, from: i) {
                    i = readTag(text, at: stop + 2)?.end ?? text.count
                } else if tag.name == "script" {
                    i = text.count
                } else {
                    // Never closed: only the tag goes.
                    unclosed.insert(tag.name)
                }
            } else if kept.contains(tag.name) {
                start(tag, text, inline, &open, &out)
            }
        }
        for _ in 0..<(open["table"] ?? 0) { out += "</table>".utf16 }
        return String(decoding: out, as: UTF16.self)
    }

    /// An end tag, kept when it closes something the mail itself opened.
    private static func end(_ name: String, _ open: inout [String: Int], _ out: inout Units) {
        if name == "br" {
            out += "<br>".utf16
            return
        }
        let key = group(name)
        guard let count = open[key], count > 0 else { return }
        open[key] = count - 1
        out += "</\(name)>".utf16
    }

    /// Any heading's end tag closes whichever heading is open.
    private static func group(_ name: String) -> String {
        ["h1", "h2", "h3", "h4", "h5", "h6"].contains(name) ? "h" : name
    }

    private static func start(
        _ tag: Tag, _ text: Units, _ inline: [String: String], _ open: inout [String: Int], _ out: inout Units
    ) {
        if !void.contains(tag.name) { open[group(tag.name), default: 0] += 1 }
        out += "<\(tag.name)".utf16
        var seen = Set<String>()
        for attribute in tag.attributes {
            // Of an attribute written twice, the first counts.
            guard isAttributeName(attribute.name), seen.insert(attribute.name).inserted else { continue }
            if attribute.name.hasPrefix("on") || droppedAttributes.contains(attribute.name) { continue }
            guard let range = attribute.value else {
                out += " \(attribute.name)".utf16
                continue
            }
            var value = String(decoding: text[range], as: UTF16.self)
            if attribute.name == "width" {
                guard let width = MailWidths.attribute(of: tag.name, value) else { continue }
                value = width
            } else if attribute.name == "style" {
                value = MailWidths.declarations(of: tag.name, value)
            } else if urlAttributes.contains(attribute.name) {
                value = url(attribute.name, value, inline)
            }
            // The value keeps its entities as the mail wrote them.
            out += " \(attribute.name)=\"".utf16
            for unit in value.utf16 {
                if unit == doubleQuote { out += "&quot;".utf16 } else { out.append(unit) }
            }
            out.append(doubleQuote)
        }
        out.append(greaterThan)
    }

    private static func url(_ name: String, _ value: String, _ inline: [String: String]) -> String {
        if name == "src" {
            let address = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if address.lowercased().hasPrefix("cid:"), let part = inline[address.dropFirst(4).lowercased()] { return part }
        }
        return scriptURLs.contains { schemeStart(of: value).hasPrefix($0) } ? "#" : value
    }

    /// The first letters of an address as the browser reads them: entities
    /// resolved, blanks inside ignored.
    private static func schemeStart(of address: String) -> String {
        let text = Units(address.utf16)
        var out = Units()
        var i = 0
        while i < text.count, out.count < 32 {
            var c = text[i]
            i += 1
            if c == ampersand, let entity = entity(text, from: i) {
                c = entity.unit
                i = entity.end
            }
            if c > 0x20 { out.append(c) }
        }
        return String(decoding: out, as: UTF16.self).lowercased()
    }

    /// The character an entity (its `&` just before `from`) stands for, where it can stand in a scheme's name.
    private static func entity(_ text: Units, from: Int) -> (unit: UInt16, end: Int)? {
        for (name, character) in [("colon;", UInt16(0x3A)), ("Tab;", 0x09), ("NewLine;", 0x0A)] {
            let units = Units(name.utf16)
            if from + units.count <= text.count, text[from..<(from + units.count)].elementsEqual(units) {
                return (character, from + units.count)
            }
        }
        guard unit(text, from) == hash else { return nil }
        var i = from + 1
        let hex = unit(text, i) == 0x78 || unit(text, i) == 0x58
        if hex { i += 1 }
        let digits = i
        var code = 0
        while let c = unit(text, i), let digit = Int(String(decoding: [c], as: UTF16.self), radix: hex ? 16 : 10) {
            code = min(code * (hex ? 16 : 10) + digit, 0xFFFF)
            i += 1
        }
        guard i > digits else { return nil }
        if unit(text, i) == semicolon { i += 1 }
        return (UInt16(code), i)
    }

    /// The end of the comment, doctype or instruction that starts at `lt`.
    static func endOfComment(_ text: Units, _ lt: Int) -> Int {
        guard unit(text, lt + 1) == bang, unit(text, lt + 2) == dash, unit(text, lt + 3) == dash else {
            return find(greaterThan, in: text, from: lt).map { $0 + 1 } ?? text.count
        }
        let start = lt + 4
        if unit(text, start) == greaterThan { return start + 1 }
        if unit(text, start) == dash, unit(text, start + 1) == greaterThan { return start + 2 }
        var i = start
        while i + 2 < text.count {
            if text[i] == dash, text[i + 1] == dash {
                if text[i + 2] == greaterThan { return i + 3 }
                if text[i + 2] == bang, unit(text, i + 3) == greaterThan { return i + 4 }
            }
            i += 1
        }
        // A comment with no end hides everything after it, here as on the page.
        return text.count
    }

    /// Where `</name` stands at or after `from`.
    static func closingTag(_ text: Units, _ name: String, from: Int) -> Int? {
        let wanted = Units(name.utf16)
        var i = from
        while let lt = find(lessThan, in: text, from: i) {
            i = lt + 1
            let after = lt + 2 + wanted.count
            guard after < text.count, text[lt + 1] == slash else { continue }
            guard isBlank(text[after]) || text[after] == slash || text[after] == greaterThan else { continue }
            if zip(text[(lt + 2)..<after], wanted).allSatisfy({ lowercase($0) == $1 }) { return lt }
        }
        return nil
    }

    /// The tag whose name starts at `start`; nil when the mail ends before it does.
    private static func readTag(_ text: Units, at start: Int) -> Tag? {
        let n = text.count
        func isEnd(_ c: UInt16) -> Bool { isBlank(c) || c == slash || c == greaterThan }
        var i = start
        while i < n, !isEnd(text[i]) { i += 1 }
        let name = lowercased(text[start..<i])
        var attributes: [Attribute] = []
        while true {
            while i < n, isBlank(text[i]) || text[i] == slash { i += 1 }
            guard i < n else { return nil }
            if text[i] == greaterThan { return Tag(name: name, attributes: attributes, end: i + 1) }
            let from = i
            i += 1
            while i < n, !isEnd(text[i]), text[i] != equals { i += 1 }
            let attribute = lowercased(text[from..<i])
            while i < n, isBlank(text[i]) { i += 1 }
            guard i < n else { return nil }
            guard text[i] == equals else {
                attributes.append(Attribute(name: attribute, value: nil))
                continue
            }
            i += 1
            while i < n, isBlank(text[i]) { i += 1 }
            guard i < n else { return nil }
            let quote = text[i]
            if quote == doubleQuote || quote == singleQuote {
                guard let close = find(quote, in: text, from: i + 1) else { return nil }
                attributes.append(Attribute(name: attribute, value: (i + 1)..<close))
                i = close + 1
            } else {
                let value = i
                while i < n, !isBlank(text[i]), text[i] != greaterThan { i += 1 }
                attributes.append(Attribute(name: attribute, value: value..<i))
            }
        }
    }

    // MARK: Code units

    static let lessThan: UInt16 = 0x3C
    static let greaterThan: UInt16 = 0x3E
    static let slash: UInt16 = 0x2F
    static let bang: UInt16 = 0x21
    static let question: UInt16 = 0x3F
    static let dash: UInt16 = 0x2D
    static let doubleQuote: UInt16 = 0x22
    static let singleQuote: UInt16 = 0x27
    private static let equals: UInt16 = 0x3D
    private static let ampersand: UInt16 = 0x26
    private static let hash: UInt16 = 0x23
    private static let semicolon: UInt16 = 0x3B

    static func unit(_ text: Units, _ i: Int) -> UInt16? { i < text.count ? text[i] : nil }

    static func find(_ wanted: UInt16, in text: Units, from: Int) -> Int? {
        var i = from
        while i < text.count {
            if text[i] == wanted { return i }
            i += 1
        }
        return nil
    }

    static func isLetter(_ c: UInt16) -> Bool { (0x61...0x7A).contains(lowercase(c)) }

    private static func isBlank(_ c: UInt16) -> Bool { c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D || c == 0x0C }

    private static func lowercase(_ c: UInt16) -> UInt16 { (0x41...0x5A).contains(c) ? c + 0x20 : c }

    /// Only the Latin letters: `K` (the Kelvin sign) is not a `k` in a tag's name.
    static func lowercased(_ text: ArraySlice<UInt16>) -> String { String(decoding: text.map(lowercase), as: UTF16.self) }

    private static func isAttributeName(_ name: String) -> Bool {
        guard let first = name.utf16.first, isLetter(first) else { return false }
        return name.utf16.allSatisfy { isLetter($0) || (0x30...0x39).contains($0) || $0 == dash || $0 == 0x5F || $0 == 0x3A || $0 == 0x2E }
    }
}

/// A mail's desktop widths let go of, so it reflows to the phone.
///
/// A 600-pixel mail is fixed widths all the way down: the wrapper table, each
/// column's cell, the boxes inside them. `max-width` cannot undo them — a table
/// is never narrower than its fixed-width contents — so they are rewritten
/// where they stand: a wide table becomes the column's full width, a cell's
/// width is left to the table, and a box of a hundred pixels or more takes the
/// width it is given. `min-width` goes. Pictures, and the small fixed things
/// (spacers, icons), keep their sizes.
enum MailWidths {
    /// A table this wide is a page column: it becomes the phone's.
    static let widePixels = 300.0
    /// A box this wide has a desktop width; narrower is a spacer or an icon.
    private static let boxPixels = 100.0

    /// Elements whose fixed width is a desktop column's, not something drawn at a size (pictures keep theirs).
    private static let fluid: Set<String> = [
        "table", "tbody", "thead", "tfoot", "tr", "td", "th", "col", "colgroup", "div", "p", "span", "center", "a",
        "font", "section", "article", "header", "footer", "main", "nav", "aside", "blockquote", "ul", "ol", "li",
        "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6", "figure", "address", "pre",
    ]
    private static let cells: Set<String> = ["td", "th", "col", "colgroup"]

    private static let pixels = try! NSRegularExpression(pattern: "^(\\d+(?:\\.\\d+)?)\\s*(?:px)?$", options: .caseInsensitive)
    private static let fixedWidth = try! NSRegularExpression(
        pattern: "(^|;)\\s*(min-width|width)\\s*:\\s*(\\d+(?:\\.\\d+)?)px\\s*(?:!\\s*important\\s*)?(?=;|$)",
        options: .caseInsensitive
    )

    /// The `width` attribute `element` keeps; nil when it goes.
    static func attribute(of element: String, _ value: String) -> String? {
        guard fluid.contains(element) else { return value }
        let written = value.trimmingCharacters(in: .whitespacesAndNewlines) as NSString
        guard let match = pixels.firstMatch(in: written as String, range: NSRange(location: 0, length: written.length)),
              let px = Double(written.substring(with: match.range(at: 1)))
        else { return value }
        if element == "table", px >= widePixels { return "100%" }
        return element == "table" || cells.contains(element) || px >= boxPixels ? nil : value
    }

    /// The `style` attribute of `element`, its fixed widths let go of.
    static func declarations(of element: String, _ style: String) -> String {
        guard fluid.contains(element) else { return style }
        return fixedWidth.replace(in: style) { d in
            let separator = d[1]
            let px = Double(d[3]) ?? 0
            if d[2].lowercased() == "min-width" { return separator }
            if element == "table", px >= widePixels { return "\(separator)width:100%" }
            if element == "table" || cells.contains(element) || px >= boxPixels { return "\(separator)width:auto" }
            return d[0]
        }
    }
}

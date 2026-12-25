import Foundation

/// Fills in a saved reply's placeholders, as the web, the phones and the Windows apps do.
///
/// The six names and the rules are the web's, from
/// `src/components/canned-responses/interpolation.ts`:
///
/// - `{{contact.name|default:"there"}}` takes its default when the name is
///   not known, which for a visitor is the ordinary case;
/// - without a default the placeholder is left out with the space it stood in:
///   "Hi {{contact.name}}, thanks" reads "Hi, thanks";
/// - an unknown name (a typo such as `{{contact.nmae}}`) stays as written, so
///   the operator sees it, and the composer does not send a message that still
///   holds one (`unresolved(in:)`).
enum CannedText {
    struct Context: Sendable {
        var contactName: String?
        var contactEmail: String?
        var workspaceName: String?
        var agentName: String?
        var agentEmail: String?

        /// `{{agent.first_name}}` is the first word of the agent's name, the
        /// same way the web splits it.
        var agentFirstName: String? {
            agentName?.split(separator: " ").first.map(String.init)
        }

        func value(for name: String) -> String? {
            let resolved: String?
            switch name {
            // Older anonymous contacts carry the literal "Visitor" as a name
            // (the server's ANON_CONTACT_NAME): no name, as on the web.
            case "contact.name":
                let trimmed = contactName?.trimmingCharacters(in: .whitespacesAndNewlines)
                resolved = trimmed?.lowercased() == "visitor" ? nil : trimmed
            case "contact.email": resolved = contactEmail
            case "workspace.name": resolved = workspaceName
            case "agent.name": resolved = agentName
            case "agent.first_name": resolved = agentFirstName
            case "agent.email": resolved = agentEmail
            default: return nil
            }
            guard let trimmed = resolved?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
                return nil
            }
            return trimmed
        }
    }

    /// The names that can be filled in, `CANNED_VARIABLES` on the web.
    private static let names: Set<String> = [
        "contact.name", "contact.email", "workspace.name",
        "agent.name", "agent.first_name", "agent.email",
    ]

    /// The web's `VAR_RE`: a dotted name in any case, then an optional
    /// `| default: "…"` (or `fallback`, or single quotes). Group 1 is the
    /// name, 2 and 3 the default.
    private static let pattern = try? NSRegularExpression(
        pattern: #"\{\{\s*([a-z_]+\.[a-z_]+)\s*(?:\|\s*(?:default|fallback)\s*:\s*(?:"([^"]*)"|'([^']*)')\s*)?\}\}"#,
        options: .caseInsensitive
    )

    /// The web's `ANY_PLACEHOLDER_RE`: anything in our three namespaces,
    /// whether or not it can be filled.
    private static let anyPattern = try? NSRegularExpression(
        pattern: #"\{\{\s*(?:contact|workspace|agent)\.[^}]*\}\}"#,
        options: .caseInsensitive
    )

    static func interpolate(_ body: String, _ context: Context) -> String {
        guard let pattern else { return body }
        let full = NSRange(body.startIndex..<body.endIndex, in: body)
        var output = ""
        var cursor = body.startIndex

        for match in pattern.matches(in: body, range: full) {
            guard let whole = Range(match.range, in: body),
                  let nameRange = Range(match.range(at: 1), in: body)
            else { continue }
            output += body[cursor..<whole.lowerBound]
            cursor = whole.upperBound

            let name = body[nameRange].lowercased()
            guard names.contains(name) else {
                output += body[whole]
                continue
            }
            let fallback = (Range(match.range(at: 2), in: body) ?? Range(match.range(at: 3), in: body))
                .map { String(body[$0]) } ?? ""
            if let value = context.value(for: name) {
                output += value
            } else if !fallback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                output += fallback
            } else {
                output.append(gap)
            }
        }
        output += body[cursor...]
        return closeGaps(output)
    }

    /// The placeholders still in an outgoing message: a typo, an unknown name,
    /// or one typed by hand. Empty when it can go as it is.
    static func unresolved(in text: String) -> [String] {
        guard let anyPattern else { return [] }
        var found: [String] = []
        for match in anyPattern.matches(in: text, range: NSRange(text.startIndex..<text.endIndex, in: text)) {
            guard let range = Range(match.range, in: text) else { continue }
            let placeholder = String(text[range])
            if !found.contains(placeholder) { found.append(placeholder) }
        }
        return found
    }

    /// Stands for a placeholder that was left out while the text around it is
    /// tidied. No saved reply can hold one: Postgres text has no NUL.
    private static let gap: Character = "\u{0}"

    /// The web's `closeGaps`, in its order: before a comma or a full stop (the
    /// Persian ones too), between two words, at a line's start, at its end.
    private static let gapRules: [(pattern: String, replacement: String)] = [
        (#"[ \t]*\x00+[ \t]*(?=[,.!?;:\u060C\u061B\u061F)\]])"#, ""),
        (#"[ \t]+\x00+[ \t]+"#, " "),
        (#"^[ \t]*\x00+[ \t]*"#, ""),
        (#"[ \t]*\x00+[ \t]*$"#, ""),
    ]

    private static func closeGaps(_ text: String) -> String {
        guard text.contains(gap) else { return text }
        var tidy = text
        for rule in gapRules {
            tidy = tidy.replacingOccurrences(
                of: "(?m)" + rule.pattern, with: rule.replacement, options: .regularExpression
            )
        }
        tidy.removeAll { $0 == gap }
        return tidy
    }
}

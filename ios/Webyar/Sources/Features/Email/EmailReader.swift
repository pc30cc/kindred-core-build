import Foundation

/// A thread as one page, the way the Android and Windows apps read mail.
///
/// The newest mail first and open, under a header that says who wrote it,
/// when, and to whom; then the earlier ones, newest first, each folded to one
/// line (a face, a name, the first words, a date) and opened with a tap. The
/// same white page and the same measurements as the Android app's
/// `EmailReader`, so a mail looks the same on every screen the operator has.
///
/// The page is always white, dark theme or not: a mail is somebody else's
/// design, drawn for white paper, and most of them are unreadable on anything
/// else.
///
/// Nothing here runs. The web view that shows this has JavaScript off, and the
/// mail's own HTML is cut down to what can be drawn: no scripts, frames,
/// forms, plugins or `<meta>`/`<base>`, and no `javascript:` links. Folding is
/// `<details>`, which the page does by itself. Links are the app's to follow
/// (`attachmentScheme` opens a file; anything else goes to the browser).
enum EmailReader {

    /// A file chip's link: `webyar-attachment:<id>` (RESPOK: `respok-attachment:`, so a
    /// long-pressed link never shows the other brand's name). The web view never loads it;
    /// the app opens the file.
    static let attachmentScheme = "\(AppBrand.id)-attachment"

    /// Where an inline picture (`cid:`) is fetched from: a scheme of the
    /// app's own, answered from the signed-in API rather than from anywhere
    /// on the network. `webyar-inline`, or `respok-inline` in RESPOK.
    static let inlineScheme = "\(AppBrand.id)-inline"

    static func attachmentLink(_ id: String) -> String { "\(attachmentScheme):\(encode(id))" }

    static func inlineURL(_ id: String) -> String { "\(inlineScheme)://part/\(encode(id))" }

    /// The attachment id a link or an inline URL names, or nil for anything else.
    static func attachmentID(of url: String) -> String? {
        let raw: Substring
        if url.hasPrefix("\(attachmentScheme):") {
            raw = url.dropFirst(attachmentScheme.count + 1)
        } else if url.hasPrefix("\(inlineScheme)://part/") {
            raw = url.dropFirst("\(inlineScheme)://part/".count)
        } else {
            return nil
        }
        guard let decoded = String(raw).removingPercentEncoding, !decoded.trimmingCharacters(in: .whitespaces).isEmpty else {
            return nil
        }
        return decoded
    }

    /// A picture drawn inside a mail is fetched up to this size; a larger
    /// one is a file to open, not something to hold a page up for.
    static let inlinePictureMaxBytes = 10 * 1024 * 1024
    /// How long the page waits for one picture before drawing on without it.
    static let inlinePictureWait: UInt64 = 20_000_000_000

    /// What a mail's file is called on disk, which is all Quick Look goes by:
    /// its name's extension when it has a real one, otherwise its type's.
    static func fileExtension(_ attachment: EmailAttachmentView) -> String? {
        if let name = attachment.filename, let dot = name.lastIndex(of: "."), dot < name.index(before: name.endIndex) {
            let ext = String(name[name.index(after: dot)...])
            if !ext.isEmpty, ext.count <= 8 { return ext }
        }
        switch attachment.contentType?.lowercased().split(separator: ";").first.map(String.init) {
        case "application/pdf": return "pdf"
        case "image/jpeg", "image/jpg": return "jpg"
        case "image/png": return "png"
        case "image/gif": return "gif"
        case "image/webp": return "webp"
        case "image/heic": return "heic"
        case "text/plain": return "txt"
        case "text/csv": return "csv"
        case "text/calendar": return "ics"
        case "application/zip": return "zip"
        case "application/msword": return "doc"
        case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": return "docx"
        case "application/vnd.ms-excel": return "xls"
        case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": return "xlsx"
        case "application/vnd.ms-powerpoint": return "ppt"
        case "application/vnd.openxmlformats-officedocument.presentationml.presentation": return "pptx"
        case "audio/mpeg": return "mp3"
        case "audio/mp4", "audio/m4a", "audio/x-m4a": return "m4a"
        case "video/mp4": return "mp4"
        case "video/quicktime": return "mov"
        default: return nil
        }
    }

    private static func encode(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? id
    }

    // MARK: - The page

    static func document(
        subject: String?,
        messages: [EmailMessageView],
        mailbox: String?,
        language: Language,
        snippet: String? = nil
    ) -> String {
        var out = ""
        out.reserveCapacity(4096 + messages.reduce(0) { $0 + ($1.htmlBody?.count ?? 0) + ($1.textBody?.count ?? 0) })
        // Left to right in every language of the app, as mail is laid out:
        // the sender's face and the subject on the left. A mail's own text
        // keeps its direction — a Persian mail still reads right to left.
        out += "<!doctype html><html dir=\"ltr\"><head><meta charset=\"utf-8\">"
        out += "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        out += "<style>" + css + side + fit + "</style></head><body>"

        let title = subject.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 } ?? Str.emailNoSubject(language)
        out += "<h1 class=\"w-s\">" + escape(title) + "</h1>"
        if messages.count > 1 {
            out += "<div class=\"w-cnt\">" + escape(EmailStr.messagesCount(language, messages.count)) + "</div>"
        }

        if let latest = messages.last {
            header(&out, latest, mailbox: mailbox, language: language)
            body(&out, latest, language: language, scope: scopeOf(messages.count - 1))
        } else {
            out += "<div class=\"w-b\" dir=\"auto\"><pre class=\"w-t\">"
                + escape(EmailBody.withoutEntities(snippet ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
                + "</pre></div>"
        }

        if messages.count > 1 {
            out += "<div class=\"w-earlier\"><div class=\"w-et\">"
                + escape(EmailStr.earlierMessages(language, messages.count - 1))
                + "</div>"
            for index in stride(from: messages.count - 2, through: 0, by: -1) {
                let m = messages[index]
                let from = MailName.parse(m.fromAddress)
                // A mail still unread is opened for the operator.
                out += m.isRead == false ? "<details class=\"w-card\" open><summary>" : "<details class=\"w-card\"><summary>"
                out += avatar(from, px: 30)
                out += "<span class=\"w-who\">" + escape(who(from, mailbox: mailbox, language: language)) + "</span>"
                if m.deliveryStatus == "draft" { out += "<span class=\"w-draft\">" + escape(EmailStr.draft(language)) + "</span>" }
                out += "<span class=\"w-sn\">" + escape(snippetOf(m)) + "</span>"
                out += "<span class=\"w-dt\">" + escape(Format.listTimestamp(m.sentAt, locale: language.locale)) + "</span>"
                out += "</summary><div class=\"w-in\"><div class=\"w-meta\">"
                out += escape("\(EmailStr.from(language)): \(m.fromAddress ?? "")")
                out += "<br>" + escape("\(EmailStr.to(language)): \(joinEmails(m.toAddresses))")
                if let cc = m.ccAddresses, !cc.isEmpty {
                    out += "<br>" + escape("\(EmailStr.cc(language)): \(joinEmails(cc))")
                }
                if m.sentAt != nil {
                    out += "<br>" + escape("\(EmailStr.date(language)): \(fullDate(m, language: language))")
                }
                out += "</div>"
                body(&out, m, language: language, scope: scopeOf(index))
                out += "</div></details>"
            }
            out += "</div>"
        }
        out += "</body></html>"
        return out
    }

    private static func header(_ out: inout String, _ m: EmailMessageView, mailbox: String?, language: Language) {
        let from = MailName.parse(m.fromAddress)
        out += "<div class=\"w-hd\">" + avatar(from, px: 40) + "<div class=\"w-hw\"><div class=\"w-hl\">"
        out += "<span class=\"w-hn\">" + escape(who(from, mailbox: mailbox, language: language)) + "</span>"
        if m.deliveryStatus == "draft" { out += "<span class=\"w-draft\">" + escape(EmailStr.draft(language)) + "</span>" }
        out += "<span class=\"w-hdt\">" + escape(fullDate(m, language: language)) + "</span></div>"
        // The address beside a name, never twice: a bare address is its own name.
        if from.name != nil {
            out += "<div class=\"w-ha\" dir=\"ltr\">" + escape(from.email) + "</div>"
        }
        let to = (m.toAddresses ?? []).map { recipient($0, mailbox: mailbox, language: language) }
        let cc = (m.ccAddresses ?? []).map { recipient($0, mailbox: mailbox, language: language) }
        if !to.isEmpty || !cc.isEmpty {
            var parts: [String] = []
            if !to.isEmpty { parts.append("\(EmailStr.to(language)): \(to.joined(separator: ", "))") }
            if !cc.isEmpty { parts.append("\(EmailStr.cc(language)): \(cc.joined(separator: ", "))") }
            out += "<div class=\"w-hr\">" + escape(parts.joined(separator: " · ")) + "</div>"
        }
        out += "</div></div>"
    }

    /// The class that confines message `index`'s own stylesheet (`MailCss`).
    private static func scopeOf(_ index: Int) -> String { "m\(index)" }

    /// The box a mail's own HTML stands in.
    ///
    /// An `<object>` with nothing to load draws what is inside it, and to the
    /// browser's parser it is a wall: no end tag inside one closes anything
    /// outside it, however the tags before it were nested. `MailHtml` never
    /// lets a mail write an `<object>` of its own and closes every table, so
    /// the only thing that ends the box is `boxClose`.
    ///
    /// It carries no class of the mail's, so no rule of the mail's stylesheet
    /// names it: what the mail says about its own page (`body{position:fixed}`)
    /// stays inside.
    private static let boxOpen = "<object class=\"w-c\" role=\"group\">"
    private static let boxClose = "</object>"

    private static func body(_ out: inout String, _ m: EmailMessageView, language: Language, scope: String) {
        let html = m.htmlBody.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        if html != nil { out += boxOpen }
        out += "<div class=\"w-b \(scope)\" dir=\"auto\">"
        if let html {
            out += sanitize(html, attachments: m.attachments ?? [], scope: scope)
        } else {
            let text = m.textBody.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
                ?? EmailBody.withoutEntities(m.snippet ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let split = EmailBody.splitQuoted(text)
            out += "<pre class=\"w-t\">" + escape(split.fresh) + "</pre>"
            if let quoted = split.quoted {
                // Plain-text mail carries its trail as "> " lines; folded, as
                // every mail client folds it.
                out += "<details class=\"w-q\"><summary>" + escape(EmailStr.showQuoted(language))
                    + "</summary><pre class=\"w-t\">" + escape(quoted) + "</pre></details>"
            }
        }
        out += "</div>"
        if html != nil { out += boxClose }
        // Inline pictures are part of the body, not files to open.
        let files = (m.attachments ?? []).filter { !isInline($0, html: html) }
        if !files.isEmpty {
            out += "<div class=\"w-files\">"
            for file in files {
                let name = file.filename.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 } ?? Str.file(language)
                out += "<a class=\"w-file\" dir=\"auto\" href=\"" + escape(attachmentLink(file.id)) + "\">📎 " + escape(name)
                if let size = file.sizeBytes {
                    out += "<span class=\"w-fs\">" + escape(Format.fileSize(size, language: language)) + "</span>"
                }
                out += "</a>"
            }
            out += "</div>"
        }
        if m.deliveryStatus == "failed" || !(m.deliveryError ?? "").trimmingCharacters(in: .whitespaces).isEmpty {
            let reason = m.deliveryError.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
            let line = [EmailStr.notDelivered(language), reason].compactMap { $0 }.joined(separator: " — ")
            out += "<div class=\"w-err\" dir=\"auto\">" + escape(line) + "</div>"
        }
    }

    /// The content id an inline picture is referred to by, without its brackets.
    static func contentID(_ attachment: EmailAttachmentView) -> String? {
        guard var cid = attachment.contentId?.trimmingCharacters(in: .whitespaces), !cid.isEmpty else { return nil }
        if cid.hasPrefix("<") { cid.removeFirst() }
        if cid.hasSuffix(">") { cid.removeLast() }
        return cid.isEmpty ? nil : cid
    }

    /// A picture the HTML draws where it stands (`cid:`), which is not also a file to list.
    private static func isInline(_ attachment: EmailAttachmentView, html: String?) -> Bool {
        guard let cid = contentID(attachment), let html else { return false }
        return html.range(of: "cid:\(cid)", options: .caseInsensitive) != nil
    }

    private static func who(_ from: MailName, mailbox: String?, language: Language) -> String {
        let mine = mailbox.map { EmailAddressing.same(from.email, $0) } ?? false
        return mine && from.name == nil ? EmailStr.me(language) : from.display
    }

    private static func recipient(_ address: EmailAddress, mailbox: String?, language: Language) -> String {
        let parsed = MailName.parse(address.email)
        if let mailbox, EmailAddressing.same(parsed.email, mailbox) { return EmailStr.me(language) }
        return parsed.display
    }

    private static func joinEmails(_ list: [EmailAddress]?) -> String {
        (list ?? []).map(\.email).joined(separator: ", ")
    }

    private static func fullDate(_ m: EmailMessageView, language: Language) -> String {
        guard let at = m.sentAt else { return "" }
        return "\(Format.dayHeader(at, locale: language.locale)) · \(Format.bubbleTime(at, locale: language.locale))"
    }

    /// The first words, on one line. A snippet and a text body are plain text:
    /// "Sara <sara@x.com> wrote" keeps its address. An older server sends
    /// Gmail's snippets HTML-escaped ("We&#39;re").
    private static func snippetOf(_ m: EmailMessageView) -> String {
        let raw = [m.snippet.map(EmailBody.withoutEntities), m.textBody].compactMap { $0 }.first { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            ?? m.htmlBody.map(EmailBody.plainText(from:))
            ?? ""
        let flat = raw
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        return String(flat.prefix(200))
    }

    /// The sender's face as the app draws one: no initials, a person on a
    /// pastel disc whose hue is the address's — the same hue `MailAvatar`
    /// gives the same sender in the list, and the Android app gives them too.
    private static func avatar(_ from: MailName, px: Int) -> String {
        let hue = MailHue.of(from.email)
        return "<span class=\"w-av\" style=\"width:\(px)px;height:\(px)px;background:hsl(\(hue),55%,88%)\">"
            + "<svg viewBox=\"0 0 24 24\"><path fill=\"hsl(\(hue),55%,32%)\" d=\"\(person)\"/></svg></span>"
    }

    // MARK: - The mail's own HTML

    /// The mail's HTML with everything that is not drawing taken out, and its
    /// stylesheet held inside the mail's own box (`scope`, see `MailCss`).
    ///
    /// JavaScript is off in the web view, so this is the second fence, not the
    /// first: it keeps a mail from bringing a form, a frame onto some other
    /// page, or a `<meta refresh>` that would navigate on its own. Styles and
    /// pictures stay — they are what makes a mail look like itself.
    static func sanitize(_ html: String, attachments: [EmailAttachmentView], scope: String = "m0") -> String {
        // Inline pictures: `cid:<content id>` → the app's own URL for that part.
        var inline: [String: String] = [:]
        for attachment in attachments {
            if let cid = contentID(attachment) { inline[cid.lowercased()] = inlineURL(attachment.id) }
        }
        return MailHtml.clean(html, scope: scope, inline: inline)
    }

    static func escape(_ text: String) -> String {
        var out = ""
        out.reserveCapacity(text.count + 16)
        // By scalar, not by character: some letters join the `<` after them
        // into one character, which would then pass as it is.
        for c in text.unicodeScalars {
            switch c {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            case "\"": out += "&quot;"
            case "'": out += "&#39;"
            default: out.unicodeScalars.append(c)
            }
        }
        return out
    }

    private static let person = "M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.4 0-8 2.5-8 5.5V21h16v-1.5c0-3-3.6-5.5-8-5.5z"

    /// The faces the page's own lines are drawn in. A mail may not bring one under these names (`MailCss`).
    static let faces = "Vazirmatn,-apple-system,'SF Pro Text',Tahoma,sans-serif"

    /// The reader's stylesheet — the Android and Windows readers' own. Every
    /// class is the reader's own (`w-…`) and no rule names a bare element, so
    /// a mail's markup never picks up the reader's look. The header is drawn
    /// above the mail (`z-index`) on white, so nothing a mail positions can
    /// cover who sent it.
    private static let css = [
        "html,body{background:#ffffff}",
        "body{margin:0;padding:14px 16px 24px;font-family:\(faces);font-size:15px;line-height:1.6;color:#1f2633;-webkit-text-size-adjust:100%;overflow-wrap:break-word}",
        "a{color:#2f6ae0}",
        ".w-s{font-size:19px;line-height:1.4;font-weight:700;color:#0f1729;margin:2px 0 4px;overflow-wrap:anywhere}",
        ".w-s,.w-cnt,.w-hd{position:relative;z-index:1;background:#ffffff}",
        ".w-cnt{font-size:12px;color:#6b7485;margin-bottom:4px}",
        ".w-hd{display:flex;align-items:flex-start;gap:12px;margin:12px 0 14px;padding-bottom:12px;border-bottom:1px solid #eef0f4}",
        ".w-hw{flex:1;min-width:0}",
        ".w-hl{display:flex;align-items:baseline;gap:8px}",
        ".w-hn{flex:1;min-width:0;font-weight:600;font-size:14.5px;color:#0f1729;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
        ".w-hdt{flex:none;font-size:12px;color:#98a2b3;white-space:nowrap}",
        ".w-draft{flex:none;font-size:12.5px;font-weight:600;color:#c62f35;white-space:nowrap}",
        ".w-ha{font-size:12.5px;color:#6b7485;overflow-wrap:anywhere}",
        ".w-hr{font-size:12.5px;color:#6b7485;margin-top:2px;overflow-wrap:anywhere}",
        ".w-t{white-space:pre-wrap;font-family:inherit;font-size:inherit;margin:0;unicode-bidi:plaintext;text-align:start}",
        ".w-q{margin-top:10px}",
        ".w-q>summary{display:inline-block;list-style:none;cursor:pointer;padding:2px 10px;border-radius:8px;background:#f1f4f9;color:#3b4252;font-size:12.5px}",
        ".w-q>summary::-webkit-details-marker{display:none}",
        ".w-q[open]>summary{margin-bottom:8px}",
        ".w-q .w-t{color:#6b7485;border-inline-start:3px solid #e3e7ee;padding-inline-start:10px}",
        ".w-err{margin-top:12px;padding:8px 12px;border-radius:8px;background:#fdecec;color:#c62f35;font-size:12.5px}",
        ".w-earlier{margin-top:26px;padding-top:14px;border-top:1px solid #e6e9ef}",
        ".w-et{font-size:12px;font-weight:600;color:#6b7485;margin:0 2px 10px}",
        ".w-card{border:1px solid #e3e7ee;border-radius:12px;margin-bottom:10px;background:#f8f9fb;overflow:hidden}",
        ".w-card[open]{background:#ffffff}",
        ".w-card>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:12px;padding:10px 14px}",
        ".w-card>summary::-webkit-details-marker{display:none}",
        ".w-av{flex:none;border-radius:50%;display:flex;align-items:center;justify-content:center;overflow:hidden}",
        ".w-av svg{width:55%;height:55%}",
        ".w-who{flex:none;max-width:40%;font-weight:600;font-size:13px;color:#0f1729;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
        ".w-sn{flex:1;min-width:0;font-size:12.5px;color:#6b7485;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
        ".w-card[open]>summary .w-sn{visibility:hidden}",
        ".w-dt{flex:none;font-size:12px;color:#98a2b3;white-space:nowrap}",
        ".w-in{padding:4px 14px 14px;border-top:1px solid #eef0f4}",
        ".w-meta{font-size:12px;color:#6b7485;margin:8px 0 12px;overflow-wrap:anywhere}",
        ".w-files{margin-top:14px;display:flex;flex-wrap:wrap;gap:6px}",
        ".w-file{font-size:12.5px;color:#3b4252;background:#f1f4f9;border-radius:8px;padding:6px 10px;text-decoration:none;max-width:100%;overflow-wrap:anywhere}",
        ".w-fs{color:#98a2b3;margin-inline-start:6px}",
    ].joined()

    /// The page's own lines — subject, sender, recipients, the folded mails'
    /// names and first words — on the left: each keeps its own word order
    /// (`plaintext`) but not its own alignment.
    private static let side = ".w-s,.w-cnt,.w-hn,.w-ha,.w-hr,.w-who,.w-sn,.w-meta,.w-et{unicode-bidi:plaintext;text-align:left}"

    /// A mail held to the phone's width: nothing wider than the column it is
    /// in, nothing insisting on a minimum width, pictures scaling with their
    /// width, and a long word or link breaking rather than overflowing.
    /// `:not(#w):not(#w)` lifts these above anything a mail's own stylesheet
    /// says. What is still wider scrolls sideways inside the mail's own box.
    ///
    /// The box around it (`.w-c`) clips and is where a mail's positioned
    /// elements end, so whatever a mail places stays inside the mail.
    private static let fit = [
        ".w-c{display:block;width:100%;position:relative;z-index:0;transform:translateZ(0);overflow:hidden}",
        ".w-b{position:relative;z-index:0;transform:translateZ(0);overflow-wrap:anywhere;overflow-x:auto;overflow-y:hidden}",
        ".w-b:not(#w):not(#w),.w-b:not(#w):not(#w) *{max-width:100%!important;min-width:0!important;box-sizing:border-box!important}",
        ".w-b:not(#w):not(#w) img{height:auto!important}",
        ".w-b:not(#w):not(#w) table{table-layout:auto!important}",
        ".w-b:not(#w):not(#w) [nowrap],.w-b:not(#w):not(#w) [style*=nowrap i]{white-space:normal!important}",
        ".w-b:not(#w):not(#w) pre,.w-b:not(#w):not(#w) [style*=\"white-space:pre\" i]{white-space:pre-wrap!important}",
    ].joined()
}

/// The hue of an address's face, the same number the Android app computes
/// (`String.hashCode`), so one sender has one colour on every phone.
enum MailHue {
    static func of(_ address: String) -> Int {
        var hash: Int32 = 0
        for unit in address.lowercased().utf16 {
            hash = hash &* 31 &+ Int32(unit)
        }
        return Int(UInt32(bitPattern: hash) % 360)
    }
}

extension NSRegularExpression {
    /// Every match replaced by what `transform` makes of its
    /// groups — `groups[0]` the whole match, an absent group the empty string.
    func replace(in text: String, _ transform: ([String]) -> String) -> String {
        let ns = text as NSString
        let matches = self.matches(in: text, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return text }
        var out = ""
        var last = 0
        for match in matches {
            out += ns.substring(with: NSRange(location: last, length: match.range.location - last))
            let groups = (0..<match.numberOfRanges).map { index -> String in
                let range = match.range(at: index)
                return range.location == NSNotFound ? "" : ns.substring(with: range)
            }
            out += transform(groups)
            last = match.range.location + match.range.length
        }
        out += ns.substring(from: last)
        return out
    }
}

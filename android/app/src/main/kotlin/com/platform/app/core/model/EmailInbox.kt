package com.platform.app.core.model

import kotlinx.serialization.Serializable
import java.time.Instant

// The Email Inbox is a real mailbox — Gmail today — and is deliberately a
// different surface from the chat inbox, right down to its own API prefix
// (`/api/email-inbox`, not `/api/email`). These types mirror
// `src/lib/emailInbox-api.ts` field for field, and the server already speaks
// camelCase here, so almost none of them need a @SerialName.

@Serializable
data class EmailAddress(val email: String)

@Serializable
data class EmailThreadSummary(
    val id: String,
    val provider: String? = null,
    val subject: String? = null,
    val participants: List<EmailAddress>? = null,
    @Serializable(InstantSerializer::class) val lastMessageAt: Instant? = null,
    val isRead: Boolean? = null,
    val isStarred: Boolean? = null,
    val labels: List<String>? = null,
    val lastMessageSnippet: String? = null,
    /** Gmail's cursor for this thread; it moves on every change, labels included. */
    val historyId: String? = null,
    val messageCount: Int? = null,
) {
    /**
     * What the thread's CONTENT is at: its message count and the time of its
     * last message, which is how the web keys its body cache. The history id
     * would also change on a read or a star, and those do not change what the
     * thread says.
     */
    val version: String get() = "${messageCount ?: "-"}|${lastMessageAt ?: "-"}"

    /**
     * Who the row is about: everyone on the thread except, where we can tell,
     * the mailbox itself.
     *
     * Falls back to the full list when excluding the mailbox would leave
     * nothing — a note to yourself is still from somebody.
     */
    fun people(excludingMailbox: String?): String {
        val all = participants.orEmpty().map { it.email }
        val others = if (excludingMailbox == null) all
        else all.filterNot { it.equals(excludingMailbox, ignoreCase = true) }
        return (others.ifEmpty { all }).joinToString(", ")
    }
}

@Serializable
data class EmailAttachmentView(
    val id: String,
    val filename: String? = null,
    val contentType: String? = null,
    val sizeBytes: Long? = null,
    val contentId: String? = null,
    val url: String? = null,
)

@Serializable
data class EmailMessageView(
    val id: String,
    val externalMessageId: String? = null,
    val direction: String? = null,
    val fromAddress: String? = null,
    val toAddresses: List<EmailAddress>? = null,
    val ccAddresses: List<EmailAddress>? = null,
    val textBody: String? = null,
    val htmlBody: String? = null,
    val snippet: String? = null,
    val isRead: Boolean? = null,
    val deliveryStatus: String? = null,
    val deliveryError: String? = null,
    @Serializable(InstantSerializer::class) val sentAt: Instant? = null,
    val attachments: List<EmailAttachmentView>? = null,
) {
    val isOutbound: Boolean get() = direction == "outbound"

    /**
     * What to show in the trail.
     *
     * The plain-text part when there is one; otherwise the HTML with its tags
     * taken out, because a mail written only in HTML is common and showing its
     * markup is worse than showing its words imperfectly.
     *
     * A WebView per message would render it properly and is the obvious next
     * step. It is also a much larger surface to get right — an email is
     * arbitrary third-party HTML, so a WebView needs JavaScript off, remote
     * content gated, and its own navigation policy, or the mail decides what
     * the app does. This stays text until that is worth building.
     */
    val displayBody: String
        get() {
            textBody?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
            htmlBody?.takeIf { it.isNotEmpty() }?.let { return EmailBody.plainText(it) }
            return snippet.orEmpty()
        }
}

@Serializable
data class EmailThreadResponse(
    val thread: EmailThreadSummary,
    val messages: List<EmailMessageView> = emptyList(),
)

@Serializable
data class EmailThreadsResponse(
    val threads: List<EmailThreadSummary> = emptyList(),
    val nextBefore: String? = null,
    /**
     * The mailbox's change cursor as of this page (Gmail's `historyId`),
     * handed back to `/changes` to learn what moved since. Absent for a
     * mailbox the server polls instead (Yahoo).
     */
    val historyId: String? = null,
)

/**
 * One connected mailbox of the workspace — a Gmail and a Yahoo can both be
 * connected — with how many of its inbox threads are unread.
 *
 * `provider` is also what every `/api/email-inbox` call takes as
 * `?provider=` to mean this mailbox rather than the default one.
 */
@Serializable
data class EmailMailbox(
    val provider: String,
    val address: String? = null,
    val status: String? = null,
    /** Unread threads in the inbox; null when the provider could not say just now. */
    val unread: Int? = null,
)

@Serializable
data class EmailMailboxesResponse(val mailboxes: List<EmailMailbox> = emptyList())

/**
 * What changed in a mailbox since a cursor (`GET /changes?since=`).
 *
 * Ids only, never content. `contentThreadIds` are the threads whose messages
 * changed — the only ones whose body a reader must fetch again; the rest
 * changed a label. `reset` means the cursor is too old to answer from (or
 * the provider has no cursors at all): reload the first page.
 */
@Serializable
data class EmailChanges(
    val historyId: String? = null,
    val threadIds: List<String> = emptyList(),
    val contentThreadIds: List<String>? = null,
    val reset: Boolean = false,
)

/**
 * One entry of a mailbox's folder menu (`GET /folders`): a system folder
 * (`inbox`, `starred`, `important`, `sent`, `drafts`, `all`, `spam`, `trash`)
 * or one of the mailbox's labels (`label:<id>`, named by [name]). Counts
 * only: [unread] where a mail client shows it (Inbox, Spam, labels), [total]
 * for Drafts.
 */
@Serializable
data class EmailMailFolder(
    val id: String,
    val kind: String = "system",
    val name: String? = null,
    val unread: Int? = null,
    val total: Int? = null,
) {
    val isLabel: Boolean get() = kind == "label" || id.startsWith("label:")

    companion object {
        const val INBOX = "inbox"

        /** What a server from before `/folders` has: the inbox. */
        val FALLBACK = listOf(EmailMailFolder(INBOX))
    }
}

@Serializable
data class EmailFoldersResponse(val folders: List<EmailMailFolder> = emptyList())

/**
 * The list's three filters inside the folder on screen: everything, what is
 * unread, what is starred.
 */
enum class EmailFolder {
    INBOX,
    UNREAD,
    STARRED;

    /** The list endpoint's own switches (`unread=true`, `starred=true`). */
    val query: List<Pair<String, String>>
        get() = when (this) {
            INBOX -> emptyList()
            UNREAD -> listOf("unread" to "true")
            STARRED -> listOf("starred" to "true")
        }
}

/**
 * A file uploaded ahead of a send. `POST /api/email-inbox/:ws/attachments`
 * answers with this and `/send` takes it back; the row is only written once
 * the message it belongs to exists.
 */
@Serializable
data class StagedEmailAttachment(
    val storageKey: String,
    val filename: String,
    val contentType: String,
    val sizeBytes: Long,
)

/** Everything a sent mail is made of. `threadId` null starts a new thread. */
data class EmailDraft(
    val threadId: String?,
    val to: List<String>,
    val cc: List<String> = emptyList(),
    val bcc: List<String> = emptyList(),
    val subject: String,
    val body: String,
    val attachments: List<StagedEmailAttachment> = emptyList(),
    /**
     * This mail's own id. The server sends one id once, so the same mail
     * tried again after a lost answer does not reach the customer twice.
     */
    val requestId: String? = null,
)

/**
 * The connected mailbox, so the screen can say whose inbox this is — and say
 * something useful when there isn't one.
 */
@Serializable
data class GmailConnection(
    val connected: Boolean? = null,
    val emailAddress: String? = null,
    val status: String? = null,
)

@Serializable
data class GmailConnectionResponse(
    val connection: GmailConnection? = null,
    val platformConfigured: Boolean? = null,
)

/**
 * Turns an HTML mail into something readable as plain text.
 *
 * Not a parser and not trying to be: it drops the parts that are never
 * content, unwraps the tags, and puts back the handful of entities that appear
 * in almost every message. Anything cleverer belongs in a WebView.
 */
object EmailBody {

    /** Elements whose content is never part of the text. */
    private val BLOCKS = listOf("script", "style", "head")
    /** Tags that end a line, by how they start. */
    private val LINE_ENDINGS = listOf("br", "/p", "/div", "/tr", "/li", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6")
    private val RUNS_OF_SPACE = Regex("[ \\t]+")
    private val RUNS_OF_BLANK_LINES = Regex("\n{3,}")

    /**
     * The named entities worth spelling out, and NOT `&amp;` — see below.
     *
     * A mail written in a rich-text editor is full of these: the em dash a
     * word processor inserts for a typed hyphen, the curly quotes it
     * substitutes, the ellipsis. Leaving them shows the operator
     * «Thanks &mdash; received.» instead of «Thanks — received.»
     */
    private val ENTITIES = mapOf(
        "&nbsp;" to " ", "&lt;" to "<", "&gt;" to ">",
        "&quot;" to "\"", "&apos;" to "'", "&zwnj;" to "‌",
        "&mdash;" to "—", "&ndash;" to "–", "&hellip;" to "…",
        "&lsquo;" to "‘", "&rsquo;" to "’",
        "&ldquo;" to "“", "&rdquo;" to "”",
        "&laquo;" to "«", "&raquo;" to "»",
        "&middot;" to "·", "&bull;" to "•",
        "&copy;" to "©", "&reg;" to "®", "&trade;" to "™",
        "&euro;" to "€", "&pound;" to "£", "&deg;" to "°",
    )

    /** Any of [ENTITIES], found in one pass over the mail. */
    private val NAMED_ENTITY = Regex(ENTITIES.keys.joinToString("|", "&(?:", ");") { it.trim('&', ';') }, RegexOption.IGNORE_CASE)

    /** `&#8212;` and `&#x2014;`, which is how much of the world's mail writes a dash. */
    private val NUMERIC_ENTITY = Regex("&#(x[0-9a-f]+|[0-9]+);", RegexOption.IGNORE_CASE)

    fun plainText(html: String): String {
        var text = withoutEntities(withoutTags(html))
        // Three blank lines in a row are an artefact of the markup, not of
        // what anybody wrote.
        text = RUNS_OF_SPACE.replace(text, " ")
        text = RUNS_OF_BLANK_LINES.replace(text, "\n\n")
        return text.trim()
    }

    /** [escaped] with its entities as the characters they stand for; what is in angle brackets stays. */
    fun withoutEntities(escaped: String): String {
        var text = escaped
        text = NAMED_ENTITY.replace(text) { ENTITIES[it.value.lowercase()] ?: it.value }
        text = NUMERIC_ENTITY.replace(text) { match ->
            val digits = match.groupValues[1]
            val code = if (digits.startsWith("x", ignoreCase = true)) {
                digits.drop(1).toIntOrNull(16)
            } else {
                digits.toIntOrNull()
            }
            // A code point outside Unicode is left exactly as it was written.
            // Showing `&#1114112;` is ugly; showing whatever it truncated to
            // would be wrong.
            if (code != null && code in 1..0x10FFFF) {
                runCatching { String(Character.toChars(code)) }.getOrDefault(match.value)
            } else {
                match.value
            }
        }
        // LAST, and that is the point of it being last: a mail that wants to
        // show the text "&mdash;" writes "&amp;mdash;", and decoding the
        // ampersand first would turn it into an em dash — quietly changing
        // what somebody wrote.
        return text.replace("&amp;", "&", ignoreCase = true)
    }

    /**
     * [html] without its tags: a line's end for one that ends a line, a space
     * for a script or stylesheet with all it holds, nothing for the rest.
     *
     * One pass: where the next `>` is, and that a name has no closing tag
     * left, is remembered, so the work grows with the length of the mail and
     * no faster.
     */
    private fun withoutTags(html: String): String {
        val out = StringBuilder(html.length)
        val unclosed = HashSet<String>()
        var i = 0
        while (true) {
            val open = html.indexOf('<', i)
            val close = if (open < 0) -1 else html.indexOf('>', open + 1)
            // No tag ends after this: what is left is text.
            if (close < 0) return out.append(html, i, html.length).toString()
            out.append(html, i, open)
            i = close + 1
            if (close == open + 1) {
                out.append("<>")
                continue
            }
            val block = BLOCKS.firstOrNull { it !in unclosed && isTag(html, open + 1, it) }
            if (block != null) {
                val end = closingTag(html, block, i)
                if (end >= 0) {
                    out.append(' ')
                    i = end
                    continue
                }
                unclosed += block
            }
            if (LINE_ENDINGS.any { html.startsWith(it, open + 1, ignoreCase = true) }) out.append('\n')
        }
    }

    private fun isTag(html: String, at: Int, name: String): Boolean {
        val after = html.getOrNull(at + name.length) ?: return false
        return !after.isLetterOrDigit() && html.startsWith(name, at, ignoreCase = true)
    }

    /** Just past `</name …>` at or after [from], or -1. */
    private fun closingTag(html: String, name: String, from: Int): Int {
        var i = html.indexOf("</", from)
        while (i >= 0) {
            if (isTag(html, i + 2, name)) return html.indexOf('>', i).let { if (it < 0) html.length else it + 1 }
            i = html.indexOf("</", i + 2)
        }
        return -1
    }

    private val QUOTE_OPENERS = listOf(
        // "On Tue, 3 Sep 2026 at 10:04, Sara <sara@x.com> wrote:" — Gmail,
        // Apple Mail and Outlook's English, which is most of what arrives.
        Regex("^\\s*On .{4,200}wrote:\\s*$", RegexOption.IGNORE_CASE),
        // The same line in Persian and Turkish clients.
        Regex("^\\s*.{0,200}نوشت:\\s*$"),
        Regex("^\\s*.{4,200}(yazdı|şunu yazdı):\\s*$", RegexOption.IGNORE_CASE),
        Regex("^\\s*-{2,}\\s*(Original Message|Forwarded message|پیام اصلی|پیام ارسال‌شده)\\s*-{2,}\\s*$", RegexOption.IGNORE_CASE),
        Regex("^\\s*From: .+$", RegexOption.IGNORE_CASE),
    )

    /**
     * The new text of a mail, and the trail it quotes — split where the
     * quote starts, so the trail can fold away the way every mail client
     * folds it. Null when nothing is quoted, and when the "quote" would be
     * the whole mail (a forward is its content, not a trail to hide).
     */
    fun splitQuoted(text: String): Pair<String, String?> {
        val lines = text.lines()
        val start = lines.indexOfFirst { line ->
            // Trimmed first: a line of blanks alone must not be tried at every blank.
            val words = line.trim()
            words.startsWith(">") || QUOTE_OPENERS.any { it.matches(words) }
        }
        if (start <= 0) return text to null
        val fresh = lines.take(start).joinToString("\n").trimEnd()
        if (fresh.isBlank()) return text to null
        return fresh to lines.drop(start).joinToString("\n").trim()
    }
}

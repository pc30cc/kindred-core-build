package com.platform.app.feature.email

/**
 * A mail's own HTML, read once from start to end and written out again.
 *
 * The mail is taken apart the way a browser takes it apart — tags, attributes,
 * comments, text, the elements whose text is not markup — and only what is on
 * the list of drawing elements is written back, each tag in one plain form.
 * So what the WebView reads is exactly what was decided here: a tag cannot
 * appear out of the pieces of a removed one, and a `<` in the text stays text.
 *
 * The work grows with the length of the mail and no faster, whatever the mail
 * holds: each closing tag is looked for once, and a name that has none left is
 * not looked for again.
 */
internal object MailHtml {

    /** What a mail is drawn with. Any other tag goes, and its content stays. */
    private val KEPT = setOf(
        "a", "abbr", "acronym", "address", "area", "article", "aside", "b", "bdi", "bdo", "big", "blockquote", "br",
        "caption", "center", "cite", "code", "col", "colgroup", "data", "dd", "del", "details", "dfn", "dir", "div",
        "dl", "dt", "em", "fieldset", "figcaption", "figure", "font", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
        "header", "hgroup", "hr", "i", "img", "ins", "kbd", "label", "legend", "li", "main", "map", "mark", "menu",
        "nav", "nobr", "ol", "p", "picture", "pre", "q", "rb", "rp", "rt", "rtc", "ruby", "s", "samp", "section",
        "small", "source", "span", "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot",
        "th", "thead", "time", "tr", "tt", "u", "ul", "var", "wbr",
    )

    /** Elements with no end tag. */
    private val VOID = setOf("area", "br", "col", "hr", "img", "source", "wbr")

    /** Elements that go together with everything inside them. */
    private val WITH_CONTENT = setOf(
        "script", "iframe", "frameset", "object", "applet", "noembed", "noframes", "textarea", "select", "template",
        "title", "svg", "math",
    )

    private val URL_ATTRIBUTES = setOf("href", "src", "background", "poster", "srcset", "longdesc", "cite", "xlink:href")

    /** `popover` among them: the browser draws one above the whole page, out of the mail's box. */
    private val DROPPED_ATTRIBUTES = setOf("srcdoc", "action", "formaction", "ping", "http-equiv", "popover")
    private val SCRIPT_URLS = listOf("javascript:", "vbscript:", "data:text/html")

    private val NUMERIC_ENTITY = Regex("&#(x[0-9a-f]+|[0-9]+);?", RegexOption.IGNORE_CASE)
    private val URL_ENTITIES = listOf("&colon;" to ":", "&Tab;" to "", "&NewLine;" to "", "&sol;" to "/")

    private class Attribute(val name: String, val value: String?)
    private class Tag(val name: String, val attributes: List<Attribute>, val end: Int)

    /**
     * [html] as it may stand in the mail's box: its stylesheets confined to
     * [scope] ([MailCss]), its desktop widths let go of, its inline pictures
     * (`cid:`) pointed at [inline]'s URL for them. Every table it opens is
     * closed again, which is what the box's own end tag relies on
     * ([EmailReader]).
     */
    fun clean(html: String, scope: String, inline: Map<String, String>): String {
        val out = StringBuilder(html.length + 256)
        val open = HashMap<String, Int>()
        val unclosed = HashSet<String>()
        var i = 0
        while (i < html.length) {
            val lt = html.indexOf('<', i)
            if (lt < 0) {
                out.append(html, i, html.length)
                break
            }
            out.append(html, i, lt)
            val next = html.getOrNull(lt + 1)
            if (next == '!' || next == '?') {
                i = endOfComment(html, lt)
                continue
            }
            val closing = next == '/'
            val name = lt + if (closing) 2 else 1
            val first = html.getOrNull(name)
            if (first == null || !isLetter(first)) {
                if (closing && first != null) {
                    // `</>` is nothing, and `</3` a comment, to a browser.
                    i = html.indexOf('>', name).let { if (it < 0) html.length else it + 1 }
                } else {
                    out.append("&lt;")
                    i = lt + 1
                }
                continue
            }
            // A tag the mail ends in the middle of is no tag at all.
            val tag = tagAt(html, name) ?: break
            i = tag.end
            if (closing) {
                end(tag.name, open, out)
                continue
            }
            when {
                tag.name == "style" -> {
                    // A stylesheet with no end would take the rest of the
                    // mail as CSS: the mail is cut there.
                    val stop = closingTag(html, "style", i)
                    if (stop < 0) break
                    out.append("<style>").append(MailCss.scope(html.substring(i, stop), scope)).append("</style>")
                    i = tagAt(html, stop + 2)?.end ?: html.length
                }
                tag.name in WITH_CONTENT && tag.name !in unclosed -> {
                    val stop = closingTag(html, tag.name, i)
                    when {
                        stop >= 0 -> i = tagAt(html, stop + 2)?.end ?: html.length
                        tag.name == "script" -> i = html.length
                        // Never closed: only the tag goes.
                        else -> unclosed += tag.name
                    }
                }
                tag.name in KEPT -> start(tag, open, inline, out)
            }
        }
        repeat(open["table"] ?: 0) { out.append("</table>") }
        return out.toString()
    }

    /** An end tag, kept when it closes something the mail itself opened. */
    private fun end(name: String, open: HashMap<String, Int>, out: StringBuilder) {
        if (name == "br") {
            out.append("<br>")
            return
        }
        val key = group(name)
        val count = open[key] ?: 0
        if (count == 0) return
        open[key] = count - 1
        out.append("</").append(name).append('>')
    }

    /** Any heading's end tag closes whichever heading is open. */
    private fun group(name: String) = if (name.length == 2 && name[0] == 'h' && name[1] in '1'..'6') "h" else name

    private fun start(tag: Tag, open: HashMap<String, Int>, inline: Map<String, String>, out: StringBuilder) {
        if (tag.name !in VOID) open.merge(group(tag.name), 1, Int::plus)
        out.append('<').append(tag.name)
        val seen = HashSet<String>()
        for (a in tag.attributes) {
            // Of an attribute written twice, the first counts.
            if (!isAttributeName(a.name) || !seen.add(a.name)) continue
            if (a.name.startsWith("on") || a.name in DROPPED_ATTRIBUTES) continue
            val value = a.value
            if (value == null) {
                out.append(' ').append(a.name)
                continue
            }
            val written = when {
                a.name == "width" -> MailWidths.attribute(tag.name, value) ?: continue
                a.name == "style" -> MailWidths.declarations(tag.name, value)
                a.name in URL_ATTRIBUTES -> url(a.name, value, inline)
                else -> value
            }
            // The value keeps its entities as the mail wrote them.
            out.append(' ').append(a.name).append("=\"").append(written.replace("\"", "&quot;")).append('"')
        }
        out.append('>')
    }

    private fun url(name: String, value: String, inline: Map<String, String>): String {
        if (name == "src") {
            val address = value.trim()
            if (address.startsWith("cid:", ignoreCase = true)) {
                inline[address.substring(4).lowercase()]?.let { return it }
            }
        }
        // Read as the browser would: entities resolved, blanks inside ignored.
        val start = StringBuilder(SCHEME_LENGTH)
        for (c in entities(value)) {
            if (c <= ' ') continue
            start.append(c.lowercaseChar())
            if (start.length == SCHEME_LENGTH) break
        }
        return if (SCRIPT_URLS.any { start.startsWith(it) }) "#" else value
    }

    /** [value] with the entities an address can be written in put back. */
    private fun entities(value: String): String {
        if ('&' !in value) return value
        val characters = NUMERIC_ENTITY.replace(value) { match ->
            val digits = match.groupValues[1]
            val code = if (digits[0] == 'x' || digits[0] == 'X') digits.drop(1).toIntOrNull(16) else digits.toIntOrNull()
            if (code != null && code in 1..0xFFFF) code.toChar().toString() else match.value
        }
        return URL_ENTITIES.fold(characters) { text, (entity, character) -> text.replace(entity, character, ignoreCase = true) }
    }

    /** The end of the comment, doctype or instruction that starts at [lt]. */
    private fun endOfComment(html: String, lt: Int): Int {
        if (!html.startsWith("<!--", lt)) {
            return html.indexOf('>', lt).let { if (it < 0) html.length else it + 1 }
        }
        val text = lt + 4
        if (html.startsWith(">", text)) return text + 1
        if (html.startsWith("->", text)) return text + 2
        var i = html.indexOf("--", text)
        while (i >= 0) {
            if (html.startsWith(">", i + 2)) return i + 3
            if (html.startsWith("!>", i + 2)) return i + 4
            i = html.indexOf("--", i + 1)
        }
        // A comment with no end hides everything after it, here as on the page.
        return html.length
    }

    /** Where `</name` stands at or after [from], or -1. */
    private fun closingTag(html: String, name: String, from: Int): Int {
        var i = html.indexOf("</", from)
        while (i >= 0) {
            val after = html.getOrNull(i + 2 + name.length)
            if (after != null && (isBlank(after) || after == '/' || after == '>') &&
                html.regionMatches(i + 2, name, 0, name.length, ignoreCase = true)
            ) {
                return i
            }
            i = html.indexOf("</", i + 2)
        }
        return -1
    }

    /** The tag whose name starts at [start], or null when the mail ends before it does. */
    private fun tagAt(html: String, start: Int): Tag? {
        val n = html.length
        var i = start
        while (i < n && !isBlank(html[i]) && html[i] != '/' && html[i] != '>') i++
        val name = html.substring(start, i).lowercase()
        val attributes = ArrayList<Attribute>(4)
        while (true) {
            while (i < n && (isBlank(html[i]) || html[i] == '/')) i++
            if (i >= n) return null
            if (html[i] == '>') return Tag(name, attributes, i + 1)
            val from = i++
            while (i < n && !isBlank(html[i]) && html[i] != '/' && html[i] != '>' && html[i] != '=') i++
            val attribute = html.substring(from, i).lowercase()
            while (i < n && isBlank(html[i])) i++
            if (i >= n) return null
            if (html[i] != '=') {
                attributes += Attribute(attribute, null)
                continue
            }
            i++
            while (i < n && isBlank(html[i])) i++
            if (i >= n) return null
            val quote = html[i]
            if (quote == '"' || quote == '\'') {
                val close = html.indexOf(quote, i + 1)
                if (close < 0) return null
                attributes += Attribute(attribute, html.substring(i + 1, close))
                i = close + 1
            } else {
                val value = i
                while (i < n && !isBlank(html[i]) && html[i] != '>') i++
                attributes += Attribute(attribute, html.substring(value, i))
            }
        }
    }

    private fun isBlank(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000C'
    private fun isLetter(c: Char) = c in 'a'..'z' || c in 'A'..'Z'
    private fun isAttributeName(name: String) =
        name.isNotEmpty() && isLetter(name[0]) && name.all { isLetter(it) || it in '0'..'9' || it == '-' || it == '_' || it == ':' || it == '.' }

    private const val SCHEME_LENGTH = 32
}

/**
 * A mail's desktop widths let go of, so it reflows to the phone.
 *
 * A 600-pixel mail is fixed widths all the way down: the wrapper table, each
 * column's cell, the boxes inside them. `max-width` cannot undo them — a table
 * is never narrower than its fixed-width contents — so they are rewritten
 * where they stand: a wide table becomes the column's full width, a cell's
 * width is left to the table, and a box of a hundred pixels or more takes the
 * width it is given. `min-width` goes. Pictures, and the small fixed things
 * (spacers, icons), keep their sizes.
 */
internal object MailWidths {

    /** A table this wide is a page column: it becomes the phone's. */
    const val WIDE_PX = 300.0

    /** A box this wide has a desktop width; narrower is a spacer or an icon. */
    private const val BOX_PX = 100.0

    /** Elements whose fixed width is a desktop column's, not something drawn at a size (pictures keep theirs). */
    private val FLUID = setOf(
        "table", "tbody", "thead", "tfoot", "tr", "td", "th", "col", "colgroup", "div", "p", "span", "center", "a",
        "font", "section", "article", "header", "footer", "main", "nav", "aside", "blockquote", "ul", "ol", "li",
        "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6", "figure", "address", "pre",
    )
    private val CELLS = setOf("td", "th", "col", "colgroup")

    private val PIXELS = Regex("(\\d+(?:\\.\\d+)?)\\s*(?:px)?", RegexOption.IGNORE_CASE)
    private val FIXED_WIDTH = Regex("(^|;)\\s*(min-width|width)\\s*:\\s*(\\d+(?:\\.\\d+)?)px\\s*(!\\s*important)?\\s*(?=;|$)", RegexOption.IGNORE_CASE)

    /** The `width` attribute [element] keeps; null when it goes. */
    fun attribute(element: String, value: String): String? {
        if (element !in FLUID) return value
        val px = PIXELS.matchEntire(value.trim())?.groupValues?.get(1)?.toDouble() ?: return value
        return when {
            element == "table" && px >= WIDE_PX -> "100%"
            element == "table" || element in CELLS || px >= BOX_PX -> null
            else -> value
        }
    }

    /** The `style` attribute of [element], its fixed widths let go of. */
    fun declarations(element: String, style: String): String {
        if (element !in FLUID) return style
        return FIXED_WIDTH.replace(style) { d ->
            val separator = d.groupValues[1]
            val px = d.groupValues[3].toDouble()
            when {
                d.groupValues[2].equals("min-width", ignoreCase = true) -> separator
                element == "table" && px >= WIDE_PX -> "${separator}width:100%"
                element == "table" || element in CELLS || px >= BOX_PX -> "${separator}width:auto"
                else -> d.value
            }
        }
    }
}

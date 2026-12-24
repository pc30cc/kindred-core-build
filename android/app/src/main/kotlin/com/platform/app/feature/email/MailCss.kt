package com.platform.app.feature.email

/**
 * A mail's own stylesheet, confined to the mail.
 *
 * A mail's `<style>` was written for a page of its own: `body{min-width:600px}`,
 * `table{width:600px}`, `h1{font-size:32px}`. Dropped into the reader as they
 * are, those rules reach the whole page — the subject, the sender, the other
 * mails of the thread — and push all of it past the screen's edge. Here every
 * selector is put under the mail's own box (`.m0 table`), and what was aimed
 * at the page itself (`html`, `body`, `:root`) is aimed at that box instead,
 * the way web mail clients have always embedded mail.
 *
 * `@media` and `@supports` blocks are kept and scoped in turn — they are how a
 * newsletter reflows for a phone. A desktop column's width in a rule
 * (`width:600px`) becomes the phone's (`width:100%`) and `min-width` goes, as
 * the reader does for the same widths written on the elements themselves. `@font-face`, `@keyframes` and `@page` are
 * kept as they are: they name no elements. (A face named like one of the
 * reader's own is not: it would redraw the sender's name.) `@import` is dropped (it would
 * fetch a stylesheet from anywhere and apply it unscoped), and so is any other
 * at-rule this does not know.
 *
 * A rule is only written back when it is whole by itself — every string,
 * bracket and `url(` in it ends inside it, read the way a browser reads them
 * ([Scan]) — so where one rule ends is the same place for the WebView as it was
 * here, and no part of a mail's stylesheet is ever read without its box in
 * front. A rule with another inside it (nesting) goes, since the inner one
 * would name elements of its own.
 */
internal object MailCss {

    /** At-rules whose blocks hold more rules, which are scoped in turn. */
    private val GROUPING = setOf("media", "supports", "container", "layer", "document", "-moz-document")

    /** At-rules kept as written: their blocks are descriptors, not selectors. */
    private val VERBATIM = setOf(
        "font-face", "keyframes", "-webkit-keyframes", "-moz-keyframes", "page",
        "font-feature-values", "counter-style", "property",
    )

    /** `<!--` and `-->` around a whole stylesheet, from mail built for clients that showed it as text. */
    private val CDO_CDC = Regex("<!--|-->")

    /** A leading `html`/`:root` or `body`, alone or with something stuck to it (`body.x`, `body[yahoo]`). */
    private val ROOT = Regex("^(?:html|:root)(?=$|[\\s>+~.#\\[:])", RegexOption.IGNORE_CASE)
    private val BODY = Regex("^body(?=$|[\\s>+~.#\\[:])", RegexOption.IGNORE_CASE)

    private val FONT_FAMILY = Regex("font-family\\s*:([^;]*)", RegexOption.IGNORE_CASE)
    private val BLANKS = Regex("\\s+")
    private val READER_FACES = EmailReader.FACES.split(',').map(::faceName).toSet()

    /** `@media` inside `@media` inside … goes no deeper than any mail needs. */
    private const val MAX_DEPTH = 6

    private val FIXED_WIDTH = Regex("(^|[;\\s])(min-width|width)\\s*:\\s*(\\d+(?:\\.\\d+)?)px(\\s*!\\s*important)?(?=\\s*(?:;|$))", RegexOption.IGNORE_CASE)

    /**
     * A rule's declarations with a desktop column's width let go of. Only
     * whole declarations go: nothing left behind may join what stood after.
     */
    private fun fluid(declarations: String): String = FIXED_WIDTH.replace(declarations) { d ->
        val separator = d.groupValues[1]
        when {
            d.groupValues[2].equals("min-width", ignoreCase = true) -> separator
            d.groupValues[3].toDouble() >= MailWidths.WIDE_PX -> "${separator}width:100%${d.groupValues[4]}"
            else -> d.value
        }
    }

    /** [css] with every rule applying inside `.[scope]` only. */
    fun scope(css: String, scope: String): String {
        // Put as the WebView will read it before anything is decided: `</`
        // never stands in a style element, and a NUL is no character.
        val read = css.replace("</", "<\\/").replace('\u0000', '\uFFFD')
        val text = CDO_CDC.replace(withoutComments(read), " ")
        val out = StringBuilder(text.length + 64)
        rules(text, 0, text.length, ".$scope", out, depth = 0)
        return out.toString()
    }

    /** Blank to CSS: a no-break space is a letter of a name. */
    private fun isBlank(c: Char) = c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\u000C'

    private fun withoutComments(css: String): String {
        val out = StringBuilder(css.length)
        var i = 0
        while (true) {
            val open = css.indexOf("/*", i)
            if (open < 0) return out.append(css, i, css.length).toString()
            out.append(css, i, open).append(' ')
            val close = css.indexOf("*/", open + 2)
            if (close < 0) return out.toString()
            i = close + 2
        }
    }

    /** The rules of [css] between [from] and [to], scoped, onto [out]. */
    private fun rules(css: String, from: Int, to: Int, scope: String, out: StringBuilder, depth: Int) {
        var i = from
        while (i < to) {
            if (isBlank(css[i]) || css[i] in ";})]") {
                i++
                continue
            }
            val head = Scan(css, to)
            val stop = head.prelude(i)
            if (stop >= to) return
            if (css[stop] == ';') {
                // A statement: @import, @charset, @namespace — none kept.
                i = stop + 1
                continue
            }
            val prelude = css.substring(i, stop).trim(::isBlank)
            val block = Scan(css, to)
            i = block.block(stop)
            // A sheet that ends inside its last rule: the rule ends with it.
            val body = css.substring(stop + 1, if (block.closed) i - 1 else to)
            // An escaped blank at the end is not there after the trim: its backslash would take the `{`.
            if (!head.whole || prelude.endsWith('\\')) continue
            if (prelude.startsWith("@")) {
                val name = prelude.drop(1).takeWhile { it.isLetterOrDigit() || it == '-' }.lowercase()
                if (name in GROUPING && depth < MAX_DEPTH) {
                    out.append(prelude).append('{')
                    rules(css, stop + 1, stop + 1 + body.length, scope, out, depth + 1)
                    out.append('}')
                } else if (name in VERBATIM && block.whole && !(name == "font-face" && isReaderFace(body))) {
                    out.append(prelude).append('{').append(body).append('}')
                }
            } else if (block.whole && !block.nested) {
                val scoped = selectors(prelude, scope)
                if (scoped.isNotEmpty()) out.append(scoped).append('{').append(fluid(body)).append('}')
            }
        }
    }

    /** Whether an `@font-face` takes a name the reader's own lines are drawn in. An escaped one is not read, so it goes too. */
    private fun isReaderFace(descriptors: String): Boolean =
        '\\' in descriptors || FONT_FAMILY.findAll(descriptors).any { faceName(it.groupValues[1]) in READER_FACES }

    private fun faceName(written: String): String =
        written.replace("\"", "").replace("'", "").trim().replace(BLANKS, " ").lowercase()

    /** Every selector of a list, scoped; one that would point beside the box is left out. */
    internal fun selectors(list: String, scope: String): String =
        split(list).mapNotNull { one(it.trim(::isBlank), scope) }.joinToString(",")

    private fun one(selector: String, scope: String): String? {
        if (selector.endsWith('\\')) return null
        var rest = selector
        if (ROOT.containsMatchIn(rest)) {
            rest = rest.substring(compoundEnd(rest)).trimStart()
            if (rest.startsWith(">")) rest = rest.substring(1).trimStart()
        }
        if (rest.isEmpty()) return scope
        if (rest[0] == '~' || rest[0] == '+') return null
        if (!BODY.containsMatchIn(rest)) return "$scope $rest"
        val inside = rest.substring(compoundEnd(rest))
        return if (inside.trimStart().let { it.startsWith("~") || it.startsWith("+") }) null else scope + inside
    }

    /** Where the first compound of [selector] (`body.x[y="z"]:not(.a .b)`) ends. */
    private fun compoundEnd(selector: String): Int {
        val scan = Scan(selector, selector.length)
        var i = 0
        while (i < selector.length && !isBlank(selector[i]) && selector[i] !in ">+~") i = scan.value(i)
        return i
    }

    /** A selector list split on its top-level commas. */
    private fun split(list: String): List<String> {
        val parts = ArrayList<String>(4)
        val scan = Scan(list, list.length)
        var start = 0
        var i = 0
        while (i < list.length) {
            if (list[i] == ',') {
                parts += list.substring(start, i)
                start = ++i
            } else {
                i = scan.value(i)
            }
        }
        parts += list.substring(start)
        return parts.filter { it.isNotBlank() }
    }

    /**
     * Steps over [css] (up to [to]) by whole values, as CSS syntax defines
     * them: a string, an escape, an unquoted `url(…)`, a bracket with all it
     * holds. [whole] turns false on anything that does not end where it should.
     */
    private class Scan(private val css: String, private val to: Int) {
        var whole = true
            private set
        /** The block stepped over last had its closing bracket. */
        var closed = true
            private set
        /** …and a `{` inside it. */
        var nested = false
            private set

        /** The `{` or `;` that ends the prelude starting at [from], or [to]. */
        fun prelude(from: Int): Int {
            var i = from
            while (i < to && css[i] != '{' && css[i] != ';') {
                if (css[i] in ")]}") whole = false
                i = value(i)
            }
            return i
        }

        /** Just past the value at [i]. */
        fun value(i: Int): Int = if (css[i] in "([{") block(i) else token(i)

        /** Just past the bracket that closes the one at [open]; [to] when none does. */
        fun block(open: Int): Int {
            val expected = StringBuilder().append(closerOf(css[open]))
            var i = open + 1
            while (i < to) {
                val c = css[i]
                when {
                    c in "([{" -> {
                        if (c == '{') nested = true
                        expected.append(closerOf(c))
                        i++
                    }
                    c in ")]}" -> {
                        i++
                        if (c == expected.last()) {
                            expected.setLength(expected.length - 1)
                            if (expected.isEmpty()) return i
                        } else {
                            whole = false
                        }
                    }
                    else -> i = token(i)
                }
            }
            closed = false
            // Only the outer block may be left open: closing it is all it takes.
            if (expected.length > 1 || css[open] != '{') whole = false
            return to
        }

        private fun closerOf(open: Char) = when (open) {
            '(' -> ')'
            '[' -> ']'
            else -> '}'
        }

        private fun token(start: Int): Int {
            val c = css[start]
            return when {
                c == '"' || c == '\'' -> string(start)
                c == '#' || c == '@' -> {
                    val end = name(start + 1)
                    // `#url(` is not a url: too odd to tell apart, and no mail needs it.
                    if (isUrl(start + 1, end)) whole = false
                    end
                }
                c == '\\' && !isEscape(start) -> {
                    whole = false
                    start + 1
                }
                else -> {
                    val end = name(start)
                    when {
                        end == start -> start + 1
                        isUrl(start, end) -> url(end)
                        else -> end
                    }
                }
            }
        }

        private fun isEscape(i: Int) = css[i] == '\\' && i + 1 < to && css[i + 1] != '\n' && css[i + 1] != '\r' && css[i + 1] != '\u000C'

        /** Just past the escape at [i]; one written in hex takes a blank after it along. */
        private fun escape(i: Int): Int {
            var end = i + 1
            while (end < to && end <= i + 6 && css[end].isHex()) end++
            if (end == i + 1) return i + 2
            if (end + 1 < to && css[end] == '\r' && css[end + 1] == '\n') return end + 2
            return if (end < to && isBlank(css[end])) end + 1 else end
        }

        private fun Char.isHex() = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'

        /** The end of the run of name characters at [start]. */
        private fun name(start: Int): Int {
            var i = start
            var plain = true
            while (i < to) {
                val c = css[i]
                when {
                    c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c == '-' || c == '_' -> i++
                    c.code >= 0x80 -> { plain = false; i++ }
                    isEscape(i) -> { plain = false; i = escape(i) }
                    else -> break
                }
            }
            // A function's name spelled in escapes could be `url`.
            if (!plain && i < to && css[i] == '(') whole = false
            return i
        }

        private fun isUrl(start: Int, end: Int) =
            end - start == 3 && end < to && css[end] == '(' && css.regionMatches(start, "url", 0, 3, ignoreCase = true)

        /** An unquoted address reads to its `)` whatever it holds; a quoted one is a function like any other. */
        private fun url(open: Int): Int {
            var i = open + 1
            while (i < to && isBlank(css[i])) i++
            if (i < to && (css[i] == '"' || css[i] == '\'')) return open
            while (i < to) {
                if (css[i] == ')') return i + 1
                i += if (isEscape(i)) 2 else 1
            }
            whole = false
            return to
        }

        private fun string(start: Int): Int {
            var i = start + 1
            while (i < to) {
                when (css[i]) {
                    css[start] -> return i + 1
                    '\\' -> i += 2
                    '\n', '\r', '\u000C' -> {
                        whole = false
                        return i
                    }
                    else -> i++
                }
            }
            whole = false
            return to
        }
    }
}

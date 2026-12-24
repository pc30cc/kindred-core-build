package com.platform.app.core

/**
 * What stays in a message box once [sent], the text it held, has gone out:
 * whatever was added after it is the next message. Words changed since stay
 * whole: which of them went is the operator's to tell.
 */
fun typedSince(sent: String, now: String): String {
    val words = sent.trim()
    val text = now.trimStart()
    if (words.isEmpty() || !text.startsWith(words)) return now
    val rest = text.substring(words.length)
    // "Monday" that became "Mondays" was changed, not added to.
    if (rest.firstOrNull()?.continuesWord() == true) return now
    return rest.trimStart()
}

/** Letters and digits, and what joins to the letter before it: a vowel mark, the zero-width non-joiner. */
private fun Char.continuesWord(): Boolean =
    isLetterOrDigit() || category == CharCategory.NON_SPACING_MARK || category == CharCategory.FORMAT

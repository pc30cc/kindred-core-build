package com.platform.app.core

import org.junit.Assert.assertEquals
import org.junit.Test

/** What is left in a message box once the words that were in it have gone. */
class TypedSinceTest {

    @Test
    fun `the words that went leave, and what was added stays`() {
        assertEquals("", typedSince("It ships tomorrow", "It ships tomorrow"))
        assertEquals("", typedSince("It ships tomorrow ", "It ships tomorrow"))
        assertEquals("and ask for a number", typedSince("It ships tomorrow", "It ships tomorrow and ask for a number"))
        assertEquals("next", typedSince(" one\n", " one\n\nnext"))
        assertEquals("شماره بگیر", typedSince("فردا می\u200Cرسد", "فردا می\u200Cرسد شماره بگیر"))
    }

    @Test
    fun `words changed since stay as they are`() {
        for (now in listOf("", "It ships on Monday", "It ships tomorrows", "Hello. It ships tomorrow")) {
            assertEquals(now, typedSince("It ships tomorrow", now))
        }
        // Another word, joined to the last one by a zero-width non-joiner.
        assertEquals("می\u200Cرسد", typedSince("می", "می\u200Cرسد"))
        // A file without a caption took no words with it.
        assertEquals("Here it is", typedSince("", "Here it is"))
    }
}

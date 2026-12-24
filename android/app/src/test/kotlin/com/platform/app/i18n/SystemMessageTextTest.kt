package com.platform.app.i18n

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A number in a system notice is written in the digits of its sentence. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SystemMessageTextTest {

    private fun rated(l: Language, json: String = """{"kind":"support_rating","score":4}""") =
        SystemMessage.text(Json.parseToJsonElement(json), l)

    @Test
    fun `a support rating's score is in the reader's digits`() {
        assertEquals("به این گفتگو ۴ از ۵ امتیاز داد", rated(Language.FA))
        assertEquals("Rated the conversation 4/5", rated(Language.EN))
        assertEquals("Sohbete 5 üzerinden 4 puan verdi", rated(Language.TR))
    }

    @Test
    fun `the comment under a rating stays as it was typed`() {
        assertEquals(
            "به این گفتگو ۵ از ۵ امتیاز داد — «\u206824/7 عالی\u2069»",
            rated(Language.FA, """{"kind":"support_rating","score":5,"comment":"24/7 عالی"}"""),
        )
    }
}

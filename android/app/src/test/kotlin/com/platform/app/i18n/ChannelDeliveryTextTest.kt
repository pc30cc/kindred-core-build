package com.platform.app.i18n

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A reply its channel did not take says so, with the reason in the operator's language. */
class ChannelDeliveryTextTest {

    private fun text(code: String?, l: Language = Language.EN, state: String = "failed") = ChannelDelivery.failureText(
        Json.parseToJsonElement(
            """{"channel_delivery":"$state"${code?.let { ""","channel_delivery_error":"$it"""" }.orEmpty()}}""",
        ),
        l,
    )

    @Test
    fun `nothing under a reply on its way or delivered`() {
        assertNull(ChannelDelivery.failureText(null, Language.EN))
        assertNull(ChannelDelivery.failureText(Json.parseToJsonElement("""{"client_message_id":"k"}"""), Language.EN))
        assertNull(text(null, state = "sent"))
        assertNull(text(null, state = "read"))
    }

    @Test
    fun `each kind of failure in words`() {
        assertEquals("Not delivered: the channel is disconnected", text("telegram_disconnected"))
        assertEquals("Not delivered: the channel is disconnected", text("whatsapp_401"))
        assertEquals("Not delivered: the customer has blocked this channel", text("telegram_403"))
        assertEquals("Not delivered: more than 24 hours since the customer last wrote", text("131047"))
        assertEquals("The file could not be delivered", text("instagram_file"))
        assertEquals("Not delivered: the channel is disconnected", text("not_connected"))
        assertEquals("Not delivered: the customer has blocked this channel", text("instagram_551"))
        assertEquals("Not delivered: more than 24 hours since the customer last wrote", text("whatsapp_131047"))
        assertEquals("The file could not be delivered", text("whatsapp_131053"))
        assertEquals("Not delivered to the customer", text("instagram_403"))
        assertEquals("Not delivered to the customer", text(null))
    }

    @Test
    fun `in the operator's language`() {
        assertEquals("به مشتری تحویل نشد", text("telegram_400", Language.FA))
        assertEquals("Müşteriye iletilmedi", text("telegram_400", Language.TR))
    }
}

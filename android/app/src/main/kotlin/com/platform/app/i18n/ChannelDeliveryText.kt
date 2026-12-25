package com.platform.app.i18n

import com.platform.app.core.model.string
import kotlinx.serialization.json.JsonElement

/**
 * What stands under a reply the customer's channel (Telegram, Bale, WhatsApp,
 * Instagram, X) did not take.
 *
 * The app's half of `shared/channels/deliveryFailure.ts`: the server leaves
 * the outcome in the message's metadata, and the codes mean the same on every
 * screen. The words are the panel's (`inbox.notDelivered`).
 */
object ChannelDelivery {

    private val DISCONNECTED = Regex("_disconnected$|^not_connected$|_401$|^(whatsapp|instagram)_190$|^x_access_withdrawn$")
    private val BLOCKED = Regex("_blocked$|^(telegram|bale)_403$|^instagram_(551|1545041)$|^x_recipient_refused$")
    private val WINDOW = Regex("_window_closed$|^(whatsapp_)?131047$|^instagram_(2534022|2018278|2018065)$")
    private val FILE = Regex("_file$|^(whatsapp_)?13105[123]$|file_not_accepted$")

    /** Null for a reply that is not marked as failed, one on its way included. */
    fun failureText(meta: JsonElement?, l: Language): String? {
        if (meta.string("channel_delivery") != "failed") return null
        val code = meta.string("channel_delivery_error").orEmpty()
        return when {
            DISCONNECTED.containsMatchIn(code) -> when (l) {
                Language.EN -> "Not delivered: the channel is disconnected"
                Language.FA -> "تحویل نشد: این کانال وصل نیست"
                Language.TR -> "İletilmedi: kanal bağlı değil"
            }
            BLOCKED.containsMatchIn(code) -> when (l) {
                Language.EN -> "Not delivered: the customer has blocked this channel"
                Language.FA -> "تحویل نشد: مشتری این کانال را مسدود کرده است"
                Language.TR -> "İletilmedi: müşteri bu kanalı engellemiş"
            }
            WINDOW.containsMatchIn(code) -> when (l) {
                Language.EN -> "Not delivered: more than 24 hours since the customer last wrote"
                Language.FA -> "تحویل نشد: بیش از ۲۴ ساعت از آخرین پیام مشتری گذشته است"
                Language.TR -> "İletilmedi: müşterinin son mesajının üzerinden 24 saatten fazla geçti"
            }
            FILE.containsMatchIn(code) -> when (l) {
                Language.EN -> "The file could not be delivered"
                Language.FA -> "فایل به مشتری تحویل نشد"
                Language.TR -> "Dosya müşteriye iletilemedi"
            }
            else -> when (l) {
                Language.EN -> "Not delivered to the customer"
                Language.FA -> "به مشتری تحویل نشد"
                Language.TR -> "Müşteriye iletilmedi"
            }
        }
    }
}

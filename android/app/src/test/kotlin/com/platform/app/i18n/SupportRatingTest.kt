package com.platform.app.i18n

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A support rating reads in one kind of digits: the score in the operator's
 * own, as the "out of 5" beside it is.
 *
 * Robolectric for the reason [ClockLabelTest] gives: the digits come from
 * `android.icu.text.NumberFormat`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SupportRatingTest {

    @Test
    fun `the score is in the operator's digits`() {
        assertEquals("به این گفتگو ۴ از ۵ امتیاز داد", StrManual.sysSupportRating(Language.FA, score = 4))
        assertEquals("Rated the conversation 4/5", StrManual.sysSupportRating(Language.EN, score = 4))
        assertEquals("Sohbete 5 üzerinden 4 puan verdi", StrManual.sysSupportRating(Language.TR, score = 4))
    }
}

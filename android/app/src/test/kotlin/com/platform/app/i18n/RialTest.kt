package com.platform.app.i18n

import com.platform.app.core.AppBrand
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * An amount kept in Rial, as each brand's readers count it (the web panel's
 * `formatAmountForEdition`, src/lib/money.ts).
 *
 * Robolectric, because the digits and the grouping come from `android.icu`.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RialTest {

    @Test
    fun `the Iranian edition reads it in Toman`() {
        assertEquals("\u2068300,000 Toman\u2069", Format.rial(3_000_000, Language.EN, asToman = true))
        assertEquals("\u2068۳۰۰٬۰۰۰ تومان\u2069", Format.rial(3_000_000, Language.FA, asToman = true))
        assertEquals("\u2068300.000 Tümen\u2069", Format.rial(3_000_000, Language.TR, asToman = true))
        assertEquals("\u2068۰ تومان\u2069", Format.rial(0, Language.FA, asToman = true))
    }

    @Test
    fun `RESPOK reads it as plain IRR`() {
        assertEquals("3,000,000 IRR", Format.rial(3_000_000, Language.EN, asToman = false))
        assertEquals("۳٬۰۰۰٬۰۰۰ IRR", Format.rial(3_000_000, Language.FA, asToman = false))
    }

    @Test
    fun `each brand says its own`() {
        assertEquals(Format.rial(500, Language.EN, asToman = !AppBrand.isRespok), Format.rial(500, Language.EN))
    }
}

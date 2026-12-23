package com.platform.app.feature.auth

import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import com.platform.app.requestReset
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * "A link was sent" is the server's success alone: it answers that for every
 * address, so a refusal or a failure means no link was asked for.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ResetRequestTest {

    private class ResetApi(private val failure: Throwable?) : ServerApi by SampleApi() {
        override suspend fun requestPasswordReset(email: String, locale: String) {
            failure?.let { throw it }
        }
    }

    @Test
    fun `a success reads as sent`() = runTest {
        assertTrue(requestReset(ResetApi(null), "sara@example.com", Language.EN).isSuccess)
    }

    @Test
    fun `every failure is reported`() = runTest {
        for (failure in listOf(ApiError.Server(429, null), ApiError.Server(503, null), ApiError.Transport())) {
            assertEquals(failure, requestReset(ResetApi(failure), "sara@example.com", Language.EN).exceptionOrNull())
        }
    }
}

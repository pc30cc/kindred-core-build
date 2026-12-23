package com.platform.app.ui

import android.content.Context
import android.os.Looper
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.platform.app.SignedInScreen
import com.platform.app.core.model.EffectiveBool
import com.platform.app.core.model.Entitlements
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.core.storage.Preferences
import com.platform.app.core.storage.SecureStore
import com.platform.app.core.storage.SessionCache
import com.platform.app.i18n.BrandStr
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.ui.design.AppTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

/**
 * Signing out from the card that covers the app when the plan has the mobile
 * app off. The app beneath stands still, so what has to be said about the
 * sign-out is said from outside it.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppLockSignOutTest {

    @get:Rule val compose = createComposeRule()

    private val en = Language.EN

    private class Api(private val locked: Boolean, private val real: SampleApi = SampleApi()) : ServerApi by real {
        override suspend fun entitlements(workspaceId: String): Entitlements {
            val base = real.entitlements(workspaceId)
            return base.copy(features = base.features.orEmpty() + ("mobile_app" to EffectiveBool(!locked)))
        }

        override suspend fun logOut() {
            throw ApiError.Transport()
        }
    }

    /**
     * Waits with the main looper let run: the session is read off the main
     * thread and answers on it, and Compose's own `waitUntil` runs that
     * looper only while something on screen is changing.
     */
    private fun until(what: String, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 60_000
        while (!condition()) {
            check(System.currentTimeMillis() < deadline) { "never happened: $what" }
            shadowOf(Looper.getMainLooper()).idle()
            compose.waitForIdle()
            Thread.sleep(10)
        }
        compose.waitForIdle()
    }

    private fun show(api: ServerApi): AppState {
        val store = SecureStore(ApplicationProvider.getApplicationContext<Context>())
        val app = AppState(api, SessionCache(store), Preferences(store))
        compose.setContent {
            val session by app.session.collectAsState()
            AppTheme(language = en, dark = false) {
                if (session is Session.SignedIn) SignedInScreen(app, api, en)
            }
        }
        until("signed in") { app.session.value is Session.SignedIn }
        return app
    }

    private fun shown(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()

    private fun assertSaid(app: AppState) {
        until("said") { ShadowToast.shownToastCount() > 0 }
        assertEquals(Str.signOutFailed(en), ShadowToast.getTextOfLatestToast())
        assertEquals("said more than once", 1, ShadowToast.shownToastCount())
        assertFalse(app.signOutFailed.value)
    }

    @Test
    fun `a sign-out from the lock card that fails says so`() {
        val app = show(Api(locked = true))
        until("the lock card") { app.mobileAppLocked.value && shown(Str.signOut(en)) }
        ShadowToast.reset()

        compose.onNodeWithText(Str.signOut(en)).performClick()
        compose.onNodeWithText(BrandStr.signOutConfirm(en)).assertIsDisplayed()
        compose.onAllNodesWithText(Str.signOut(en)).onLast().performClick()

        assertSaid(app)
    }

    @Test
    fun `and so does one from the app itself, once`() {
        val app = show(Api(locked = false))
        ShadowToast.reset()

        app.logOut()

        assertSaid(app)
    }
}

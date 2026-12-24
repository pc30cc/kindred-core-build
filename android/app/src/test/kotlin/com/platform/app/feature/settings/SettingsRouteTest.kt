package com.platform.app.feature.settings

import android.content.Context
import android.os.Looper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.test.core.app.ApplicationProvider
import com.platform.app.core.model.AvailabilityResponse
import com.platform.app.core.model.AvailabilityUpdate
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.core.storage.Preferences
import com.platform.app.core.storage.SecureStore
import com.platform.app.core.storage.SessionCache
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.ui.AppState
import com.platform.app.ui.design.AppTheme
import com.platform.app.ui.nav.SettingsRoute
import kotlinx.coroutines.CompletableDeferred
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import kotlin.math.abs

/**
 * Settings as a page that is left and come back to. Its model lives as long
 * as the session, so what it said on the last visit is still in hand.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w420dp-h3000dp")
class SettingsRouteTest {

    @get:Rule val compose = createComposeRule()

    private val en = Language.EN

    /** The page's own lifecycle, which the test moves: resumed is on screen, started is not. */
    private class Page : LifecycleOwner {
        val registry = LifecycleRegistry(this)
        override val lifecycle: Lifecycle get() = registry
    }

    private class RefusingApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        var hold: CompletableDeferred<Unit>? = null
        override suspend fun updateAvailability(update: AvailabilityUpdate): AvailabilityResponse {
            hold?.await()
            throw ApiError.Transport()
        }
    }

    /**
     * Waits with the main looper let run: what is stored is read off the
     * main thread and answers on it, and Compose's own `waitUntil` runs that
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

    private fun show(api: ServerApi, page: Page) {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val store = SecureStore(context)
        val app = AppState(api, SessionCache(store), Preferences(store))
        compose.runOnUiThread { page.registry.currentState = Lifecycle.State.RESUMED }
        compose.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides page) {
                AppTheme(language = en, dark = false) {
                    SettingsRoute(
                        appState = app,
                        api = api,
                        language = en,
                        onOpenProfile = {},
                        onOpenSecurity = {},
                        onOpenNotifications = {},
                        bottomInset = 0.dp,
                    )
                }
            }
        }
        until("the switches are read") {
            compose.onAllNodesWithText(Str.availabilityForceOffline(en)).fetchSemanticsNodes().isNotEmpty()
        }
    }

    /** The switch on the row of that name: the switches carry no name of their own. */
    private fun forceOffline(): SemanticsNodeInteraction {
        val row = compose.onNodeWithText(Str.availabilityForceOffline(en)).fetchSemanticsNode().boundsInRoot
        val switches = compose.onAllNodes(isToggleable())
        val nearest = switches.fetchSemanticsNodes().map { abs(it.boundsInRoot.center.y - row.center.y) }
        return switches[nearest.indexOf(nearest.min())]
    }

    private fun move(page: Page, state: Lifecycle.State) {
        compose.runOnUiThread { page.registry.currentState = state }
        compose.waitForIdle()
    }

    private fun saveFailedShown() =
        compose.onAllNodesWithText(Str.availabilitySaveFailed(en)).fetchSemanticsNodes().isNotEmpty()

    /** The switches are read again on the way back, so the last visit's failure has nothing left to say. */
    @Test
    fun `a failure that was read is gone on the next visit`() {
        val page = Page()
        show(RefusingApi(), page)
        forceOffline().performClick()
        until("the failure is shown") { saveFailedShown() }

        move(page, Lifecycle.State.STARTED)
        move(page, Lifecycle.State.RESUMED)

        compose.onNodeWithText(Str.availabilitySaveFailed(en)).assertDoesNotExist()
        compose.onNodeWithText(Str.availabilityForceOffline(en)).assertIsDisplayed()
    }

    /** A change refused while the operator was elsewhere is still said when they come back. */
    @Test
    fun `a failure that came while the page was away is shown on the next visit`() {
        val page = Page()
        val answer = CompletableDeferred<Unit>()
        show(RefusingApi().apply { hold = answer }, page)
        forceOffline().performClick()
        compose.waitForIdle()

        move(page, Lifecycle.State.STARTED)
        answer.complete(Unit)
        compose.waitForIdle()
        move(page, Lifecycle.State.RESUMED)

        until("the failure is shown") { saveFailedShown() }
        compose.onNodeWithText(Str.availabilitySaveFailed(en)).assertIsDisplayed()
    }
}

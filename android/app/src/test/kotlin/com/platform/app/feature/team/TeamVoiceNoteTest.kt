package com.platform.app.feature.team

import android.Manifest
import android.app.Application
import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import com.platform.app.core.net.SampleApi
import com.platform.app.core.storage.Preferences
import com.platform.app.core.storage.SecureStore
import com.platform.app.core.storage.SessionCache
import com.platform.app.i18n.Language
import com.platform.app.ui.A11y
import com.platform.app.ui.AppState
import com.platform.app.ui.nav.TeamThreadRoute
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The microphone of a colleague's thread records, as a visitor chat's does. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TeamVoiceNoteTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun `tapping the microphone starts a recording, and stopping it brings the field back`() {
        val context: Context = ApplicationProvider.getApplicationContext()
        shadowOf(context as Application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val api = SampleApi()
        val store = SecureStore(context)
        val app = AppState(api, SessionCache(store), Preferences(store))
        val colleagues = ColleaguesViewModel(api) { Language.EN }
        compose.setContent {
            TeamThreadRoute("u-2", app, api, colleagues, Language.EN, onBack = {}, onCall = {})
        }

        compose.onNodeWithTag("composer.record").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(A11y.COMPOSER_STOP_RECORDING).assertIsDisplayed()

        // Nothing was captured here, so there is no note to hear.
        compose.onNodeWithTag(A11y.COMPOSER_STOP_RECORDING).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("composer.record").assertIsDisplayed()
    }
}

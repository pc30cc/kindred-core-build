package com.platform.app.feature.team

import android.Manifest
import android.app.Application
import android.content.Context
import android.media.MediaRecorder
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
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadows.ShadowMediaRecorder
import java.io.File

/** The microphone of a colleague's thread records, as a visitor chat's does. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TeamVoiceNoteTest {

    @get:Rule val compose = createComposeRule()

    /** A recorder that writes something, and that a test can bring to its longest. */
    @Implements(MediaRecorder::class)
    class FillingRecorder : ShadowMediaRecorder() {
        @RealObject lateinit var real: MediaRecorder

        @Implementation
        override fun setOutputFile(path: String) {
            super.setOutputFile(path)
            File(path).writeBytes(ByteArray(20_000))
            last = this
        }

        fun reachesItsLongest() =
            infoListener.onInfo(real, MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED, 0)

        companion object {
            var last: FillingRecorder? = null
        }
    }

    /** Past the longest a note can be nothing is captured, so nothing says it is. */
    @Test
    @Config(sdk = [34], shadows = [FillingRecorder::class])
    fun `a note at its longest ends there and waits to be heard`() {
        openThread()
        compose.onNodeWithTag("composer.record").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(A11y.COMPOSER_STOP_RECORDING).assertIsDisplayed()

        compose.runOnUiThread { FillingRecorder.last!!.reachesItsLongest() }
        compose.waitForIdle()
        compose.onNodeWithTag(A11y.COMPOSER_STOP_RECORDING).assertDoesNotExist()
        compose.onNodeWithTag(A11y.COMPOSER_RECORDED).assertIsDisplayed()
    }

    @Test
    fun `tapping the microphone starts a recording, and stopping it brings the field back`() {
        openThread()

        compose.onNodeWithTag("composer.record").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(A11y.COMPOSER_STOP_RECORDING).assertIsDisplayed()

        // Nothing was captured here, so there is no note to hear.
        compose.onNodeWithTag(A11y.COMPOSER_STOP_RECORDING).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("composer.record").assertIsDisplayed()
    }

    private fun openThread() {
        val context: Context = ApplicationProvider.getApplicationContext()
        shadowOf(context as Application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val api = SampleApi()
        val store = SecureStore(context)
        val app = AppState(api, SessionCache(store), Preferences(store))
        val colleagues = ColleaguesViewModel(api) { Language.EN }
        compose.setContent {
            TeamThreadRoute("u-2", app, api, colleagues, Language.EN, onBack = {}, onCall = {})
        }
    }
}

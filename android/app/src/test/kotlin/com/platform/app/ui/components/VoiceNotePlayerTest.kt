package com.platform.app.ui.components

import android.content.Context
import android.media.AudioManager
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.platform.app.feature.chat.VoiceRecorder
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowMediaPlayer
import org.robolectric.shadows.util.DataSource
import java.io.File
import java.time.Duration

/**
 * When a voice note plays, when it stops, and where it starts again.
 *
 * Robolectric's `MediaPlayer` decodes nothing; it keeps a clock and the
 * states, which is what these rules are about.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class VoiceNotePlayerTest {

    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val audio = shadowOf(context.getSystemService(AudioManager::class.java))
    private val opened = mutableListOf<VoiceNotePlayer>()

    @After fun release() = opened.forEach { it.release() }

    /** A note that plays for [millis] and says it is [reported] long. */
    private fun note(name: String, millis: Int = 3_000, reported: Int = millis): VoiceNotePlayer {
        val file = File(context.cacheDir, name)
        ShadowMediaPlayer.addMediaInfo(
            DataSource.toDataSource(file.absolutePath),
            ShadowMediaPlayer.MediaInfo(millis, 0).apply { duration = reported },
        )
        val player = VoiceNotePlayer.of(context, file)
        assertNotNull("the note was refused", player)
        return player!!.also(opened::add)
    }

    private fun after(millis: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(millis))

    /** What a browser's live recording is: sound, and no length in its header. */
    private fun noteWithoutLength() = note("no-length.webm", reported = -1)

    @Test
    fun `a note whose file does not say its length plays`() {
        val note = noteWithoutLength()
        assertEquals(0.0, note.durationSeconds, 0.0)

        note.toggle()
        after(1_000)
        note.sample()

        assertTrue(note.isPlaying)
        assertEquals(1.0, note.displayedSeconds, 0.05)
        assertEquals(0f, note.progress)
    }

    @Test
    fun `a note without a length goes on from where it was paused`() {
        val note = noteWithoutLength()
        note.toggle()
        after(1_000)
        note.toggle()
        assertFalse(note.isPlaying)

        note.toggle()
        after(500)
        note.sample()

        assertEquals(1.5, note.elapsedSeconds, 0.05)
    }

    @Test
    fun `a note without a length stays where it is when its bars are touched`() {
        val note = noteWithoutLength()
        note.toggle()
        after(1_000)

        note.seekTo(0.8f)
        after(10)
        note.sample()

        assertEquals(1.0, note.elapsedSeconds, 0.05)
    }

    @Test
    fun `a note that ended starts from the top, with or without a length`() {
        listOf(note("known.m4a"), noteWithoutLength()).forEach { note ->
            note.toggle()
            after(3_100)
            assertFalse(note.isPlaying)

            note.toggle()
            after(200)
            note.sample()

            assertTrue(note.isPlaying)
            assertEquals(0.2, note.elapsedSeconds, 0.05)
        }
    }

    @Test
    fun `a note that ended leaves its bar full, and plays on from where it is scrubbed back to`() {
        val note = note("known.m4a")
        note.toggle()
        after(3_100)
        assertEquals(1f, note.progress)

        note.seekTo(0.5f)
        after(10)
        note.toggle()

        // Robolectric's clock restarts a finished player from zero whatever it
        // was moved to, so what is read here is the place toggle() kept.
        assertTrue(note.isPlaying)
        assertEquals(1.5, note.elapsedSeconds, 0.05)
    }

    @Test
    fun `a note stops when a call or another app takes the speaker`() {
        listOf(AudioManager.AUDIOFOCUS_LOSS, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT).forEach { change ->
            val note = note("known.m4a")
            note.toggle()
            after(500)

            audio.lastAudioFocusRequest.listener?.onAudioFocusChange(change)

            assertFalse("still playing after $change", note.isPlaying)
        }
    }

    /** A notification's chime asks for less than the speaker. */
    @Test
    fun `a note plays on under a short sound`() {
        val note = note("known.m4a")
        note.toggle()

        audio.lastAudioFocusRequest.listener?.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)

        assertTrue(note.isPlaying)
    }

    @Test
    fun `a note does not start while the speaker is refused`() {
        audio.setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        val note = note("known.m4a")

        note.toggle()

        assertFalse(note.isPlaying)
    }

    @Test
    fun `a note never plays into the operator's own recording`() {
        val note = note("known.m4a")
        note.toggle()
        after(500)

        val recorder = VoiceRecorder(context)
        assertNull(recorder.start {})
        assertFalse("still playing under the recording", note.isPlaying)

        note.toggle()
        assertFalse("started under the recording", note.isPlaying)

        recorder.cancel()
        note.toggle()
        assertTrue(note.isPlaying)
    }
}

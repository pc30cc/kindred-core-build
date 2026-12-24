package com.platform.app.feature.chat

import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.platform.app.LocalAppGraph
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A thread's voice notes, as its [Composer] asks for them: see [rememberVoiceNotes]. */
class VoiceNotes internal constructor(
    /** Non-null while a note is being recorded: how long, in seconds. */
    val recordingSeconds: Int?,
    /** A finished recording waiting to be heard and sent, or thrown away. */
    val recorded: RecordedVoice?,
    val start: () -> Unit,
    val discardRecording: () -> Unit,
    val finish: () -> Unit,
    val sendRecorded: () -> Unit,
    val discardRecorded: () -> Unit,
)

/**
 * Recording a voice note in a thread, a visitor's or a colleague's: the
 * microphone and its permission, the timer, and the finished note until it is
 * sent or thrown away.
 *
 * [report] says what went wrong; [send] is the thread's own way to send a file.
 */
@Composable
fun rememberVoiceNotes(
    language: Language,
    report: (String) -> Unit,
    send: (bytes: ByteArray, fileName: String, mimeType: String) -> Unit,
): VoiceNotes {
    val context = LocalContext.current

    // The recorder holds the microphone, so it is remembered against the
    // context rather than created per recomposition, and it is stopped when
    // the screen goes away — a recorder left running keeps the mic and the
    // next app to ask for it is told no.
    val recorder = remember(context) { VoiceRecorder(context) }
    var recordingSeconds by remember { mutableStateOf<Int?>(null) }
    DisposableEffect(recorder) { onDispose { recorder.cancel() } }
    // A finished recording, held until it is sent or thrown away. Its file
    // goes with the screen if neither happens — a note left in the cache is
    // a stranger's voice on the next operator's phone.
    var recorded by remember { mutableStateOf<RecordedVoice?>(null) }
    val pendingClip = rememberUpdatedState(recorded)
    DisposableEffect(Unit) { onDispose { pendingClip.value?.file?.delete() } }
    // The app leaving the screen mid-recording ends the recording there,
    // kept to be heard like any finished one. From Android 9 an app in the
    // background hears only silence, and a note left recording would go on
    // filling with it — its timer still counting — until the operator comes
    // back, up to the five-minute cap.
    fun endAndKeep() {
        if (recordingSeconds == null) return
        recordingSeconds = null
        recorder.finishToFile()?.let { file ->
            recorded = RecordedVoice(file, recorder.fileName, recorder.mimeType)
        }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { endAndKeep() }

    LaunchedEffect(recordingSeconds != null) {
        if (recordingSeconds == null) return@LaunchedEffect
        while (true) {
            delay(1_000)
            recordingSeconds = (recordingSeconds ?: 0) + 1
        }
    }

    fun begin() {
        // A note at its longest ends the same way: the recorder captures
        // nothing past that, so the timer must not go on as if it did.
        when (recorder.start(onFull = ::endAndKeep)) {
            null -> recordingSeconds = 0
            VoiceRecorder.Failure.PERMISSION_DENIED -> report(Str.microphoneDenied(language))
            VoiceRecorder.Failure.UNAVAILABLE -> report(Str.recordingFailed(language))
        }
    }

    // Asked at the moment the operator taps the microphone, never at launch:
    // a permission dialog on first run, before anyone has asked for anything,
    // is how an app teaches people to say no.
    val micPermission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) begin() else report(Str.microphoneDenied(language))
    }

    // The app's scope, when there is one, for reading a note that has been
    // sent: the file is taken off the disk as it is read, so a read that
    // ended with the screen would lose a note the operator has just sent.
    val screenScope = rememberCoroutineScope()
    val readScope = LocalAppGraph.current?.appScope ?: screenScope

    return VoiceNotes(
        recordingSeconds = recordingSeconds,
        recorded = recorded,
        start = {
            val already = ContextCompat.checkSelfPermission(
                context, android.Manifest.permission.RECORD_AUDIO,
            ) == PackageManager.PERMISSION_GRANTED
            if (already) begin() else micPermission.launch(android.Manifest.permission.RECORD_AUDIO)
        },
        discardRecording = {
            recorder.cancel()
            recordingSeconds = null
        },
        finish = {
            val file = recorder.finishToFile()
            recordingSeconds = null
            if (file == null) {
                // Under a second is a mis-tap, not a message.
                report(Str.recordingFailed(language))
            } else {
                // Held, not sent: the operator hears it first, then sends
                // it or throws it away.
                recorded = RecordedVoice(file, recorder.fileName, recorder.mimeType)
            }
        },
        sendRecorded = {
            recorded?.let { clip ->
                recorded = null
                // Read off the main thread: five minutes of a note is a few
                // megabytes, and reading it here would hold the whole screen.
                readScope.launch {
                    val bytes = withContext(Dispatchers.IO) {
                        runCatching { clip.file.readBytes() }.getOrNull().also { clip.file.delete() }
                    }
                    if (bytes == null) {
                        report(Str.recordingFailed(language))
                    } else {
                        send(bytes, clip.fileName, clip.mimeType)
                    }
                }
            }
        },
        discardRecorded = {
            recorded?.file?.delete()
            recorded = null
        },
    )
}

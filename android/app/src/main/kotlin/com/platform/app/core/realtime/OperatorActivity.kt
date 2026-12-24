package com.platform.app.core.realtime

import com.platform.app.core.Diag
import com.platform.app.core.net.ServerApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException

/**
 * Tells the server the operator is at work in the app, as the web panel and
 * the desktop apps do: a beat every two minutes while the app is in front,
 * saying whether the screen was touched since the last one. Chat routing
 * reads it: a touch keeps the operator active, five minutes without one makes
 * them away, and half an hour without one takes them out of routing
 * (docs/operations/CHAT_ROUTING.md, "Available").
 *
 * Going to the background ends this phone's part at once, as closing a panel
 * tab does; the operator's other devices keep theirs. Best effort: a beat
 * that failed is made up for by the next.
 */
class OperatorActivity(
    private val api: ServerApi,
    private val appScope: CoroutineScope,
    private val diag: Diag = Diag.Android,
) {
    @Volatile
    private var interacted = true

    /** A touch or a key anywhere in the app. */
    fun noteInteraction() {
        interacted = true
    }

    /** Beats for [workspaceId] until cancelled. Bringing the app to the front is itself an interaction. */
    suspend fun run(workspaceId: String) {
        // One id per stretch in front: the server closes it with the leave.
        val sourceId = "app-${UUID.randomUUID()}"
        interacted = true
        try {
            while (true) {
                val touched = interacted
                interacted = false
                try {
                    api.operatorHeartbeat(workspaceId, sourceId, touched)
                } catch (e: Throwable) {
                    if (e is CancellationException) throw e
                    // The touch is not lost with the beat that carried it.
                    if (touched) interacted = true
                    diag.info("Activity", "beat failed: ${e::class.simpleName}")
                }
                delay(BEAT_MS)
            }
        } finally {
            // Not awaited: the next workspace's run does not wait for it.
            appScope.launch {
                try {
                    api.operatorLeave(workspaceId, sourceId)
                } catch (e: Throwable) {
                    if (e is CancellationException) throw e
                }
            }
        }
    }

    companion object {
        const val BEAT_MS = 2 * 60_000L
    }
}

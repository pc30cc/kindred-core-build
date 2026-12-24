package com.platform.app.core.realtime

import com.platform.app.core.Diag
import com.platform.app.core.model.Message
import com.platform.app.core.model.RealtimeEventPayload
import com.platform.app.core.sync.RealtimeHealth
import com.platform.app.core.sync.SyncCoordinator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/**
 * Decides WHEN there is a socket; [RealtimeClient] decides how.
 *
 * There is one exactly while the app is in front and somebody is signed in
 * to a workspace. It is not kept alive in the background — no foreground
 * service, no wake lock, no socket held open in a pocket: once the app is
 * out of sight the operator's notifications come by push, which the system
 * delivers through Doze and battery optimisation where a socket of ours
 * would not survive anyway. Coming back to the front opens a new socket and
 * the sync layer reconciles what push did not carry.
 *
 * A workspace switch is a new socket too: `collectLatest` cancels the old
 * run — closing its socket, which ends its subscriptions — before the new
 * one negotiates tokens for the new workspace.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RealtimeCoordinator(
    private val clientFactory: (RealtimeSink) -> RealtimeClient,
    private val sync: SyncCoordinator,
    private val appScope: CoroutineScope,
    private val diag: Diag = Diag.Android,
    /** Beats for as long as the app is in front with a workspace, whatever the socket does. */
    private val activity: OperatorActivity? = null,
) {
    private val foreground = MutableStateFlow(false)
    private val workspace = MutableStateFlow<String?>(null)
    private var client: RealtimeClient? = null

    private val sink = object : RealtimeSink {
        override fun onMessage(workspaceId: String, message: Message) = sync.onRealtimeMessage(workspaceId, message)
        override fun onEvent(workspaceId: String, event: RealtimeEventPayload) = sync.onRealtimeEvent(workspaceId, event)
        override fun onConnected() = sync.onRealtimeConnected()
        override fun onReconnected(recovered: Boolean) = sync.onRealtimeReconnected(recovered)
        override fun onHealth(health: RealtimeHealth) {
            sync.setRealtime(health)
        }
    }

    init {
        appScope.launch {
            combine(foreground, workspace) { fg, ws -> if (fg) ws else null }
                .distinctUntilChanged()
                .collectLatest { ws ->
                    if (ws == null) {
                        sync.setRealtime(RealtimeHealth.IDLE)
                        return@collectLatest
                    }
                    diag.info("Realtime", "starting for workspace ${Diag.id(ws)}")
                    val running = clientFactory(sink)
                    client = running
                    try {
                        coroutineScope {
                            val beats = activity?.let { launch { it.run(ws) } }
                            running.run(ws)
                            beats?.join()
                        }
                    } finally {
                        if (client === running) client = null
                        diag.info("Realtime", "stopped for workspace ${Diag.id(ws)}")
                    }
                }
        }
    }

    fun setForeground(value: Boolean) {
        foreground.value = value
    }

    /** The workspace in front of the signed-in operator; null when signed out. */
    fun setWorkspace(workspaceId: String?) {
        workspace.value = workspaceId
    }

    /**
     * The network came back: a client waiting out a backoff tries now, and
     * a read the sync layer still owes is made now.
     *
     * This is the only place the app hears about the network, so it tells
     * the sync layer as well as the socket. Where there is no socket to
     * reconnect (a server on polling, or realtime refused), telling the
     * socket alone would leave the owed read waiting for a poll that backed
     * off to five minutes while the phone was offline.
     */
    fun onNetworkAvailable() {
        client?.nudge()
        sync.onNetworkAvailable()
    }
}

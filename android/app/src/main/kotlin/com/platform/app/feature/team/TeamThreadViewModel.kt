package com.platform.app.feature.team

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.model.TeamMessage
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import com.platform.app.i18n.StrAndroid
import com.platform.app.i18n.displayText
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import com.platform.app.core.runCatchingUnlessCancelled
import com.platform.app.core.typedSince
import com.platform.app.core.sync.TeamSignal
import com.platform.app.core.sync.UnsentFile
import com.platform.app.core.sync.UnsentStore
import com.platform.app.core.sync.UnsentText
import com.platform.app.core.sync.newMessageId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

sealed interface TeamThreadState {
    data object Loading : TeamThreadState
    data class Loaded(val messages: List<TeamMessage>) : TeamThreadState
    data class Failed(val message: String) : TeamThreadState
}

/**
 * One colleague's thread.
 *
 * Polled every ten seconds, which is what the console does. A colleague
 * answering while you are looking at the screen should not need a pull to
 * appear, and there is no socket for internal messages to arrive on.
 */
class TeamThreadViewModel(
    private val api: ServerApi,
    /**
     * Where a send and an upload run: the app's scope when there is one. In
     * this model's own they would be cancelled the moment the operator left
     * the thread, and nobody would be told.
     */
    private val outlive: CoroutineScope? = null,
    /** Where what did not go is kept: the app's, so that the next opening of the thread can say so. */
    private val unsent: UnsentStore = UnsentStore(),
    /** Last, so a caller can write `TeamThreadViewModel(api) { language }`. */
    private val language: () -> Language,
) : ViewModel() {

    private val _state = MutableStateFlow<TeamThreadState>(TeamThreadState.Loading)
    val state: StateFlow<TeamThreadState> = _state.asStateFlow()

    /**
     * Our own id, as the server reports it.
     *
     * Which is how a message is known to be ours. Trusting the session's user
     * id instead would be one more thing that can drift out of step with what
     * the thread endpoint thinks.
     */
    private val _me = MutableStateFlow<String?>(null)
    val me: StateFlow<String?> = _me.asStateFlow()

    private val _draft = MutableStateFlow("")
    val draft: StateFlow<String> = _draft.asStateFlow()

    private val _sending = MutableStateFlow(false)
    val sending: StateFlow<Boolean> = _sending.asStateFlow()

    private val _sendFailed = MutableStateFlow(false)
    val sendFailed: StateFlow<Boolean> = _sendFailed.asStateFlow()

    /**
     * A problem with something the operator just did, in their own words.
     *
     * Separate from [sendFailed], which is one fixed sentence about the
     * network. "This file is too large" is not that sentence, and telling an
     * operator their 40 MB video failed because they are offline sends them
     * to check their connection.
     */
    private val _notice = MutableStateFlow<String?>(null)
    val notice: StateFlow<String?> = _notice.asStateFlow()

    /** A file for this colleague that did not go: [retryFile] or [discardFile]. */
    private val _unsentFile = MutableStateFlow<UnsentFile?>(null)
    val unsentFile: StateFlow<UnsentFile?> = _unsentFile.asStateFlow()

    /** One send at a time, in the order they were made. */
    private val turn = Mutex()

    /** Sends made and not yet finished, for [sending]. */
    private var underWay = 0

    /** Moves at every [open], and when this model goes: what a send was made in is still on screen only while it has not. */
    private var opening = 0

    /** A message as it was last sent, and the id it went under. */
    private class Attempt(val thread: String, val body: String, val clientMessageId: String)

    /**
     * The message still without an answer: it may have arrived with only its
     * answer lost, so sent again unchanged it is the same one. Once its words
     * are gone from the box, the same words written anew are another message.
     */
    private var attempt: Attempt? = null
    private var unsentJob: Job? = null

    private var workspaceId: String? = null
    private var peerId: String? = null

    /**
     * Reads of the thread, numbered as they are asked for, and the newest one
     * on screen. Several can be on their way at once — the poll's, and the one
     * after a send — and an older one answered last must not put back a
     * transcript without the message just sent.
     */
    private var asked = 0
    private var shown = 0

    /** Whether [pollWhileVisible] has run before: the next run is a return. */
    private var visibleBefore = false

    fun open(workspaceId: String, peerId: String) {
        if (this.workspaceId == workspaceId && this.peerId == peerId) return
        this.workspaceId = workspaceId
        this.peerId = peerId
        _state.value = TeamThreadState.Loading
        _draft.value = ""
        attempt = null
        opening++
        followUnsent(UnsentStore.team(workspaceId, peerId))
        load()
    }

    override fun onCleared() {
        opening++
    }

    /**
     * What did not reach this colleague, whichever visit to the thread it was
     * sent in: a file waits over the composer, and words go back into it.
     */
    private fun followUnsent(thread: String) {
        unsentJob?.cancel()
        _unsentFile.value = null
        unsentJob = viewModelScope.launch {
            launch { unsent.files.collect { _unsentFile.value = it[thread]?.firstOrNull() } }
            unsent.texts.collect {
                val text = unsent.takeText(thread) ?: return@collect
                attempt = Attempt(thread, text.body, text.clientMessageId)
                _draft.update { typed -> if (typed.isBlank()) text.body else text.body + "\n" + typed }
                failed(text.error)
            }
        }
    }

    fun setDraft(value: String) {
        _draft.value = value
        if (value.isBlank()) attempt = null
    }

    fun dismissSendError() {
        _sendFailed.value = false
    }

    fun report(message: String) {
        _notice.value = message
    }

    fun dismissNotice() {
        _notice.value = null
    }

    private fun load() {
        val workspace = workspaceId ?: return
        val peer = peerId ?: return
        val read = ++asked
        viewModelScope.launch {
            val result = runCatching { api.teamThread(workspace, peer) }
            // Opened again under another workspace while this was on its
            // way — a notification tap that switches workspace keeps the
            // same colleague's screen, and this model with it. The answer is
            // the old workspace's thread, and the new one's own load has the say.
            if (workspace != workspaceId || peer != peerId || read < shown) return@launch
            result
                .onSuccess {
                    shown = read
                    _me.value = it.me
                    _state.value = TeamThreadState.Loaded(it.messages)
                    // Tell the server after the thread is on screen, not
                    // before: a read receipt for a thread that failed to load
                    // is a lie.
                    runCatching { api.markTeamThreadRead(workspace, peer) }
                }
                .onFailure {
                    // A thread that another read has put on screen stays there.
                    if (_state.value !is TeamThreadState.Loaded) {
                        _state.value = TeamThreadState.Failed(it.displayText(language()))
                    }
                }
        }
    }

    fun retry() {
        _state.value = TeamThreadState.Loading
        load()
    }

    /**
     * Re-reads the thread without blanking it.
     *
     * [load] goes through Loading, which after a send would throw the
     * transcript away and put a placeholder where the operator's own message
     * had just appeared.
     */
    private suspend fun reload() {
        val workspace = workspaceId ?: return
        val peer = peerId ?: return
        val read = ++asked
        runCatching { api.teamThread(workspace, peer) }.onSuccess {
            // As in [load]: an answer for the workspace this was, not the one it is.
            if (workspace != workspaceId || peer != peerId || read < shown) return
            shown = read
            _me.value = it.me
            _state.value = TeamThreadState.Loaded(it.messages)
            // New from them, and on screen: read. Otherwise the colleagues'
            // count would go on counting what the operator is looking at.
            if (it.messages.any { m -> m.senderId == peer && m.readAt == null }) {
                runCatching { api.markTeamThreadRead(workspace, peer) }
            }
        }
        // A failure here means only the refresh failed; the message went. The
        // ten-second poll will pick it up.
    }

    /**
     * Re-reads the thread every ten seconds, and whenever the server says a
     * message moved in it, for as long as somebody is looking at it.
     *
     * A suspend function the screen runs rather than a job this model starts,
     * and the difference is not cosmetic. A view model sits in the navigation
     * back stack: one that started its own loop would go on polling a thread
     * the operator left twenty minutes ago, from a phone in a pocket. The
     * caller ties this to the screen being resumed, so it stops when the
     * screen does.
     *
     * It also makes the model testable. An endless `delay` inside
     * `viewModelScope` never lets a test scheduler go idle, which is a hang
     * rather than a failure — the worst kind to debug.
     */
    suspend fun pollWhileVisible(signals: Flow<TeamSignal>? = null) {
        // The first time on screen, [open]'s own load is the read, and one
        // more straight after it would be the same request twice. Every time
        // after that — back from the background, or back through the very
        // notification this colleague's new message raised — the thread is
        // read at once. The screen was paused, so nothing was listening to
        // [signals] while that message arrived: without this it would stay
        // out of the transcript, and unread on the server, for up to a whole
        // poll after the operator taps through to see it.
        val returning = visibleBefore
        visibleBefore = true
        // [signals] is the operator's own realtime channel: a message in this
        // thread re-reads it at once rather than at the next tick.
        followTeam(
            signals = signals,
            pollMs = POLL_MILLIS,
            wanted = { signal -> peerId?.let(signal::involves) == true },
            immediately = returning,
            // While a send is in flight too: an upload can take minutes, and
            // what the colleague writes meanwhile is read as it arrives. The
            // read after the send is newer than any of these ([shown]), so
            // none of them can take the message just sent off the screen.
            refresh = ::reload,
        )
    }

    fun send() {
        val typed = _draft.value
        val body = typed.trim()
        val workspace = workspaceId ?: return
        val peer = peerId ?: return
        if (body.isEmpty() || _sending.value) return
        if (body.length > MAX_BODY_CHARS) {
            // Said now, beside the words, rather than after a round trip
            // that comes back as a bare 400.
            _notice.value = StrAndroid.messageTooLong(language(), MAX_BODY_CHARS)
            return
        }

        val session = unsent.session
        val madeIn = opening
        val thread = UnsentStore.team(workspace, peer)
        val message = attempt?.takeIf { it.thread == thread && it.body == body }
            ?: Attempt(thread, body, newMessageId())
        attempt = message
        inTurn(
            session,
            send = { api.sendTeamMessage(workspace, peer, body, message.clientMessageId) },
            sent = {
                if (attempt === message) attempt = null
                // Only what went: the composer stays live during the send,
                // and words typed while it was on its way are the next
                // message, not this one.
                if (madeIn == opening) _draft.update { typedSince(typed, it) }
            },
            notSent = { error ->
                // On screen, the words are still in the box.
                if (madeIn == opening) failed(error)
                else unsent.keep(session, thread, UnsentText(body, error, message.clientMessageId))
            },
        )
    }

    /**
     * Makes a send, after any made before it, wherever the operator goes
     * meanwhile. The thread is read again only while it is on screen: that
     * read marks what it finds as read.
     *
     * A session that ended takes its sends with it — one that had to wait its
     * turn would otherwise go out as whoever signed in next.
     */
    private fun inTurn(session: Int, send: suspend () -> Unit, sent: () -> Unit, notSent: (Throwable) -> Unit) {
        val madeIn = opening
        underWay++
        _sending.value = true
        _sendFailed.value = false
        (outlive ?: viewModelScope).launch {
            try {
                runCatchingUnlessCancelled { turn.withLock { if (unsent.session == session) send() } }
                    .onSuccess {
                        sent()
                        if (madeIn == opening) viewModelScope.launch { reload() }.join()
                    }
                    .onFailure(notSent)
            } finally {
                underWay--
                _sending.value = underWay > 0
            }
        }
    }

    /**
     * Where a failed send is said.
     *
     * A connection that never reached the server is [sendFailed]'s one
     * sentence about the network. A server that answered and refused — the
     * file it will not take, a colleague no longer in the workspace — says
     * why in [notice], because "you are offline" over a refusal sends the
     * operator to check a connection that demonstrably works.
     */
    private fun failed(error: Throwable) {
        if (error is ApiError && error !is ApiError.Transport) {
            _notice.value = error.displayText(language())
        } else {
            _sendFailed.value = true
        }
    }

    /**
     * A photo, a document or a voice note.
     *
     * Two steps, like the visitor chat: reserve a row and push the bytes, then
     * hand the id to the message. The reservation carries no conversation — an
     * internal file belongs to the workspace and to the operator who uploaded
     * it, and the server checks both before it will let a message name it.
     *
     * One made while another send is on its way waits for it. One that fails
     * is kept ([unsentFile]): a voice note exists nowhere else once recorded.
     */
    fun sendAttachment(bytes: ByteArray, fileName: String, mimeType: String) =
        sendFile(UnsentFile(bytes, fileName, mimeType))

    fun retryFile() = takeUnsentFile(::sendFile)

    fun discardFile() = takeUnsentFile {}

    private fun takeUnsentFile(then: (UnsentFile) -> Unit) {
        val workspace = workspaceId ?: return
        val peer = peerId ?: return
        val file = _unsentFile.value ?: return
        // Once: a second tap finds it gone.
        if (unsent.take(UnsentStore.team(workspace, peer), file)) then(file)
    }

    private fun sendFile(file: UnsentFile) {
        val workspace = workspaceId ?: return
        val peer = peerId ?: return
        val session = unsent.session
        val madeIn = opening
        inTurn(
            session,
            send = {
                val attachmentId = file.attachmentId ?: api.uploadAttachment(
                    conversationId = null,
                    workspaceId = workspace,
                    fileName = file.fileName,
                    mimeType = file.mimeType,
                    bytes = file.bytes,
                )
                file.attachmentId = attachmentId
                if (unsent.session == session) {
                    api.sendTeamMessage(workspace, peer, body = "", file.clientMessageId, attachmentId)
                }
            },
            sent = {},
            notSent = { error ->
                // Refused rather than lost on the way: the server may no
                // longer hold the file, so the next try uploads it again.
                if (error !is ApiError.Transport) file.attachmentId = null
                unsent.keep(session, UnsentStore.team(workspace, peer), file)
                if (madeIn == opening) failed(error)
            },
        )
    }

    suspend fun attachment(id: String): ByteArray? =
        runCatching { api.attachmentData(id) }.getOrNull()

    companion object {
        /** What the console polls at. */
        private const val POLL_MILLIS = 10_000L

        /** The server's own limit on a message (`body` in server/routes/teamChat.ts). */
        const val MAX_BODY_CHARS = 5000
    }
}

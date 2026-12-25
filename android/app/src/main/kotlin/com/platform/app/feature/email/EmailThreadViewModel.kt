package com.platform.app.feature.email

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.model.EmailMessageView
import com.platform.app.core.model.EmailThreadResponse
import com.platform.app.core.model.EmailThreadSummary
import com.platform.app.core.typedSince
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import com.platform.app.i18n.displayText
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface EmailThreadState {
    data object Loading : EmailThreadState
    data class Loaded(val messages: List<EmailMessageView>) : EmailThreadState
    data class Failed(val message: String) : EmailThreadState
}

/** One thread: the trail, and a box to answer it. */
class EmailThreadViewModel(
    private val api: ServerApi,
    private val language: () -> Language,
) : ViewModel() {

    private val _state = MutableStateFlow<EmailThreadState>(EmailThreadState.Loading)
    val state: StateFlow<EmailThreadState> = _state.asStateFlow()

    private val _thread = MutableStateFlow<EmailThreadSummary?>(null)
    val thread: StateFlow<EmailThreadSummary?> = _thread.asStateFlow()

    private val _draft = MutableStateFlow("")
    val draft: StateFlow<String> = _draft.asStateFlow()

    private val _sending = MutableStateFlow(false)
    val sending: StateFlow<Boolean> = _sending.asStateFlow()

    private val _sendFailed = MutableStateFlow(false)
    val sendFailed: StateFlow<Boolean> = _sendFailed.asStateFlow()

    private var workspaceId: String? = null
    private var threadId: String? = null
    /** The mailbox the thread is in (`gmail`, `yahoo`); null is the server's default. */
    private var provider: String? = null
    /** The folder it was opened from (`spam`, `drafts`, …); null is the inbox. */
    private var folder: String? = null
    private var remember: (EmailThreadResponse) -> Unit = {}

    val isStarred: Boolean get() = _thread.value?.isStarred == true

    /**
     * Shows [threadId]. With [cached] — the thread as this device last read
     * it, its content unchanged since — nothing is asked of the server but
     * the read receipt, if it was unread.
     */
    fun open(
        workspaceId: String,
        threadId: String,
        known: EmailThreadSummary?,
        mailbox: String? = null,
        cached: EmailThreadResponse? = null,
        remember: (EmailThreadResponse) -> Unit = {},
        folder: String? = null,
    ) {
        if (this.workspaceId == workspaceId && this.threadId == threadId && this.provider == mailbox && this.folder == folder) return
        this.workspaceId = workspaceId
        this.threadId = threadId
        this.provider = mailbox
        this.folder = folder
        this.remember = remember
        // The summary the list already has, so the subject is on screen before
        // the trail arrives rather than appearing a second later.
        _thread.value = known
        _draft.value = ""
        if (cached != null) {
            _thread.value = cached.thread.copy(isRead = true, isStarred = known?.isStarred ?: cached.thread.isStarred)
            _state.value = EmailThreadState.Loaded(cached.messages)
            if (known?.isRead != true) {
                viewModelScope.launch { runCatching { api.setEmailThreadRead(workspaceId, threadId, isRead = true, mailbox = mailbox) } }
            }
            return
        }
        _state.value = EmailThreadState.Loading
        load()
    }

    fun setDraft(value: String) {
        _draft.value = value
    }

    fun dismissSendError() {
        _sendFailed.value = false
    }

    private fun load() {
        val workspace = workspaceId ?: return
        val id = threadId ?: return
        val mailbox = provider
        val box = folder
        viewModelScope.launch {
            runCatching { api.emailThread(workspace, id, mailbox, box) }
                .onSuccess {
                    if (workspace != workspaceId || id != threadId) return@onSuccess
                    _thread.value = it.thread
                    _state.value = EmailThreadState.Loaded(it.messages)
                    remember(it)
                    // Opening a thread is what reading it means.
                    if (it.thread.isRead != true) {
                        runCatching { api.setEmailThreadRead(workspace, id, isRead = true, mailbox = mailbox) }
                    }
                }
                .onFailure {
                    if (workspace != workspaceId || id != threadId) return@onFailure
                    // A mail on screen stays there when it could not be read again.
                    if (_state.value is EmailThreadState.Loaded) return@onFailure
                    _state.value = EmailThreadState.Failed(it.displayText(language()))
                }
        }
    }

    fun retry() {
        _state.value = EmailThreadState.Loading
        load()
    }

    /**
     * Read again without a spinner — coming back from the composer, the
     * reply that was just sent should be in the trail.
     */
    fun reloadQuietly() {
        if (_state.value is EmailThreadState.Loaded) load()
    }

    /**
     * Starred, optimistically.
     *
     * The star flips under the thumb and the request follows. A failure leaves
     * the app disagreeing with the server about one boolean until the next
     * load, which is a better trade than a star that waits half a second to
     * decide whether it meant it.
     */
    fun toggleStar() {
        val workspace = workspaceId ?: return
        val current = _thread.value ?: return
        val next = current.isStarred != true
        _thread.value = current.copy(isStarred = next)
        viewModelScope.launch {
            runCatching { api.setEmailThreadStarred(workspace, current.id, next, provider) }
        }
    }

    // "Mark unread" is not here: the screen leaves the moment it is chosen,
    // and this model's scope goes with it — the request would be cancelled
    // on its way out. The mailbox's own model, which outlives the thread,
    // sends it (EmailInboxViewModel.setRead).

    /**
     * Who a reply goes to.
     *
     * The last person who wrote in, which is what "reply" means to everyone
     * who has ever used a mail client. In a thread we only ever sent to,
     * whoever the last mail went to; then the thread's participants.
     */
    fun recipients(mailbox: String?): List<String> {
        // Bare addresses: Gmail's senders arrive as `Name <a@b>`, and the
        // server takes back only the address.
        val messages = (_state.value as? EmailThreadState.Loaded)?.messages.orEmpty()
        messages.lastOrNull { !it.isOutbound }?.fromAddress
            ?.let(EmailComposeViewModel::address)?.takeIf { it.isNotEmpty() }
            ?.let { return listOf(it) }
        EmailComposeViewModel.sentTo(messages, mailbox).takeIf { it.isNotEmpty() }?.let { return it }

        val all = _thread.value?.participants.orEmpty()
            .map { EmailComposeViewModel.address(it.email) }
            .filter { it.isNotEmpty() }
        if (mailbox == null) return all
        return all.filterNot { EmailComposeViewModel.sameAddress(it, mailbox) }
    }

    /**
     * Sends and reloads, so the trail shows what was recorded rather than an
     * optimistic copy of it — a mail that bounced is a row with a delivery
     * failure on it, and inventing the row would hide that.
     */
    fun send(mailbox: String?) {
        val typed = _draft.value
        val body = typed.trim()
        val workspace = workspaceId ?: return
        val current = _thread.value ?: return
        if (body.isEmpty() || _sending.value) return

        val to = recipients(mailbox)
        if (to.isEmpty()) {
            // Nowhere to send it. Better said now than after a round trip
            // that comes back with a validation error.
            _sendFailed.value = true
            return
        }

        _sending.value = true
        _sendFailed.value = false
        viewModelScope.launch {
            runCatching {
                // The server rewrites the subject from the thread when it is
                // given a `thread_id`, so what goes up here is only a
                // fallback for the case where it cannot find one. Never
                // empty, though: the route validates `subject` (min 1)
                // before it looks at the thread, so a thread with no
                // subject — which mail allows — would 400 on every reply.
                api.sendEmail(
                    workspaceId = workspace,
                    threadId = current.id,
                    to = to,
                    subject = current.subject?.takeIf { it.isNotBlank() } ?: "Re:",
                    body = body,
                )
            }
                .onSuccess {
                    // Only what went: words typed while it was on its way
                    // are the next reply.
                    _draft.update { typedSince(typed, it) }
                    load()
                }
                .onFailure { _sendFailed.value = true }
            _sending.value = false
        }
    }
}

package com.platform.app.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.model.NotificationPrefs
import com.platform.app.core.model.NotificationPrefsUpdate
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.displayText
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The state of the notifications screen.
 *
 * [prefs] is null only before the first answer arrives. After that it is
 * always the operator's real settings — including while a change is in
 * flight, because the switch moves the moment it is touched.
 */
data class NotificationsState(
    val prefs: NotificationPrefs? = null,
    val loading: Boolean = true,
    /** Non-null when the screen could not be read at all. */
    val loadError: String? = null,
    /** How many changes are on their way to the server. */
    val saving: Int = 0,
    /** Set when a change came back refused; cleared by the next success. */
    val saveError: String? = null,
) {
    val isSaving: Boolean get() = saving > 0
}

/**
 * Reads and writes one operator's notification preferences.
 *
 * There is no Save button, which is the console's choice too: a screen of
 * switches with a Save button is a screen people leave without saving. The
 * switch moves immediately and the request follows, and a request that fails
 * puts the switch back — which is the only honest thing to do with a control
 * that claims to have already taken effect.
 */
class NotificationsViewModel(
    private val api: ServerApi,
    private val language: () -> Language,
) : ViewModel() {

    private val _state = MutableStateFlow(NotificationsState())
    val state: StateFlow<NotificationsState> = _state.asStateFlow()

    /**
     * Requests numbered as they are sent, and the newest one whose answer —
     * the whole row — is in [answer].
     *
     * Two switches flipped in quick succession are two requests, and their
     * answers can come back in either order. An answer older than the one in
     * hand is dropped: it is a snapshot from before the newer change.
     * Touched only on the main thread, like the state itself.
     */
    private var sent = 0
    private var answered = 0
    private var answer: NotificationPrefs? = null

    /** One change of the row, as [set] was given it. */
    private class Change(val apply: (NotificationPrefs) -> NotificationPrefs)

    /**
     * What was changed since nothing was last on its way, in the order it was
     * asked for; a refused change leaves the list.
     *
     * The screen is always [answer] with these on top. An answer that left
     * the server before an older change reached it does not carry that
     * change, so the ones already saved stay here too until the last request
     * is back. And a refused change simply goes: what it covered — the saved
     * value, or a newer change of the same setting — is what shows again.
     */
    private val changes = mutableListOf<Change>()

    private fun shown(): NotificationPrefs? =
        answer?.let { changes.fold(it) { row, change -> change.apply(row) } }

    /** The whole row from the server, as the answer to request [number]. */
    private fun accept(number: Int, row: NotificationPrefs) {
        if (number < answered) return
        answered = number
        answer = row
    }

    init {
        load()
    }

    fun load() {
        _state.update { it.copy(loading = true, loadError = null) }
        val mine = ++sent
        viewModelScope.launch {
            runCatching { api.notificationPrefs() }
                .onSuccess { prefs ->
                    accept(mine, prefs)
                    _state.update {
                        it.copy(
                            prefs = shown(),
                            loading = false,
                            loadError = null,
                        )
                    }
                }
                .onFailure { error ->
                    _state.update {
                        it.copy(
                            loading = false,
                            // A screen that cannot be read says so; a screen
                            // that could be read once keeps what it had.
                            loadError = if (it.prefs == null) {
                                error.displayText(language())
                            } else {
                                null
                            },
                        )
                    }
                }
        }
    }

    /**
     * Moves one switch and tells the server.
     *
     * [apply] is what the switch does to the local copy; [field] is the one
     * key to send. Both are given because they are genuinely different
     * things — the whole row cannot be sent back, or two phones editing two
     * different switches would each undo the other.
     */
    fun set(
        apply: (NotificationPrefs) -> NotificationPrefs,
        field: NotificationPrefsUpdate,
    ) {
        val before = _state.value.prefs ?: return
        val after = apply(before)
        if (after == before) return

        val change = Change(apply)
        changes += change
        _state.update { it.copy(prefs = after, saving = it.saving + 1, saveError = null) }
        val mine = ++sent
        viewModelScope.launch {
            runCatching { api.updateNotificationPrefs(field) }
                // The server's answer wins: it carries any field this build
                // does not know about, and any value it decided to normalise.
                .onSuccess { fresh ->
                    accept(mine, fresh)
                    // The only change in play: its own answer has it already.
                    if (answered == mine && changes.size == 1) changes.clear()
                    settle(saveError = null)
                }
                // Put it back. A switch left where the operator moved it,
                // after the change was refused, is a lie the app tells every
                // time they look at it.
                .onFailure { error ->
                    changes -= change
                    settle(saveError = error.displayText(language()))
                }
        }
    }

    /** One change came back, saved or refused. */
    private fun settle(saveError: String?) {
        val row = shown()
        val saving = (_state.value.saving - 1).coerceAtLeast(0)
        if (saving == 0) {
            // Nothing on its way any more: this is what the server holds.
            answer = row
            changes.clear()
        }
        _state.update { it.copy(prefs = row, saving = saving, saveError = saveError) }
    }

    fun dismissSaveError() {
        _state.update { it.copy(saveError = null) }
    }
}

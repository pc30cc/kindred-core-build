package com.platform.app.feature.contacts

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.WorkspaceRows
import com.platform.app.core.model.Contact
import com.platform.app.core.model.VisitorProfile
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import com.platform.app.i18n.displayText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface ContactsState {
    data object Loading : ContactsState
    data class Loaded(val contacts: List<Contact>) : ContactsState
    /** [offline]: no answer came back at all, rather than a refusal. */
    data class Failed(val message: String, val offline: Boolean = false) : ContactsState
}

/**
 * Everyone the workspace has ever spoken to.
 *
 * Search is client-side here for the same reason as the inbox — the contacts
 * endpoint takes no query — but with one difference worth naming: this list is
 * not paged, so it is the whole address book rather than a page of it. On a
 * large workspace that is a big response, and the day it becomes a problem the
 * fix is a server parameter, not a cleverer filter here.
 */
class ContactsViewModel(
    private val api: ServerApi,
    private val language: () -> Language,
) : ViewModel(), WorkspaceRows {

    private val _state = MutableStateFlow<ContactsState>(ContactsState.Loading)
    val state: StateFlow<ContactsState> = _state.asStateFlow()

    private val _query = MutableStateFlow("")
    val query: StateFlow<String> = _query.asStateFlow()

    private val _intel = MutableStateFlow<Map<String, VisitorProfile>>(emptyMap())
    val intel: StateFlow<Map<String, VisitorProfile>> = _intel.asStateFlow()

    private val _refreshing = MutableStateFlow(false)
    val refreshing: StateFlow<Boolean> = _refreshing.asStateFlow()

    private var workspaceId: String? = null

    /** Null until a read has succeeded: "not known yet" is not "nobody". */
    private var loaded: List<Contact>? = null
    private var loadJob: Job? = null
    private var intelJob: Job? = null

    fun bind(workspaceId: String) {
        if (this.workspaceId == workspaceId) return
        this.workspaceId = workspaceId
        forgetLast()
        load()
    }

    override fun unbind(): Boolean {
        if (workspaceId == null) return false
        workspaceId = null
        forgetLast()
        _refreshing.value = false
        _state.value = ContactsState.Loading
        return true
    }

    /**
     * Nothing of the last workspace survives: not its rows (which search
     * would re-show, and the detail screen would read), not its answers
     * still on the way.
     */
    private fun forgetLast() {
        loadJob?.cancel()
        intelJob?.cancel()
        loaded = null
        _query.value = ""
        _intel.value = emptyMap()
    }

    fun setQuery(value: String) {
        _query.value = value
        publish()
    }

    fun refresh() {
        _refreshing.value = true
        load(showSkeleton = false)
    }

    fun retry() = load()

    private fun load(showSkeleton: Boolean = true) {
        val workspace = workspaceId ?: run {
            _refreshing.value = false
            return
        }
        if (showSkeleton) _state.value = ContactsState.Loading
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            try {
                val contacts = api.contacts(workspace)
                if (workspaceId != workspace) return@launch
                loaded = contacts
                publish()
                loadIntel(workspace, contacts)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                // A refresh that fails keeps the list it has; only a first
                // load has nothing to fall back on.
                if (workspaceId == workspace && (showSkeleton || loaded.isNullOrEmpty())) {
                    _state.value = ContactsState.Failed(e.displayText(language()), offline = e is ApiError.Transport)
                }
            } finally {
                if (workspaceId == workspace) _refreshing.value = false
            }
        }
    }

    /**
     * The device and country behind each contact.
     *
     * The same endpoint the inbox uses, keyed by contact rather than by
     * conversation — so a visitor cannot appear as an Android phone from
     * Türkiye on one screen and as bare initials on the next. Decorative: a
     * failure leaves the list rendering exactly as it is. A locked contact is
     * not asked about: its row shows nothing of it.
     */
    private fun loadIntel(workspace: String, contacts: List<Contact>) {
        val ids = contacts.filterNot { it.locked }.map { it.id }
        if (ids.isEmpty()) return
        intelJob?.cancel()
        intelJob = viewModelScope.launch {
            try {
                val intel = api.visitorIntelByContact(workspace, ids)
                if (workspaceId == workspace) _intel.value = intel
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                // Decorative: the list renders exactly as it is without it.
            }
        }
    }

    /**
     * What the search leaves of the rows held. Before any have been read
     * there is nothing to say, and the loader or the failure (with its
     * Retry) stays: the terms are kept, and apply when the rows land.
     */
    private fun publish() {
        val rows = loaded ?: return
        val terms = _query.value.trim().lowercase()
        _state.value = ContactsState.Loaded(
            if (terms.isEmpty()) rows else rows.filter { it.matches(terms) }
        )
    }

    /** Name, address, number, code — every handle a contact can be found by. */
    private fun Contact.matches(needle: String): Boolean =
        listOfNotNull(name, email, phone, visitorCode)
            .any { it.lowercase().contains(needle) }

    /** The one already in hand, so the detail screen does not refetch a list. */
    fun contact(id: String): Contact? = loaded?.firstOrNull { it.id == id }
}

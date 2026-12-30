package com.platform.app.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.net.AccountDeletion
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.displayText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DeleteAccountForm(
    val password: String = "",
    val busy: Boolean = false,
    val error: String? = null,
    /** The workspaces that have to change hands first; null until the server says so. */
    val blockedBy: List<String>? = null,
    /** The "are you sure" is up. */
    val confirming: Boolean = false,
)

/** Removing one's own account; [onDeleted] is told once the server has done it. */
class DeleteAccountViewModel(
    private val api: ServerApi,
    private val onDeleted: () -> Unit,
    private val language: () -> Language,
) : ViewModel() {
    private val _form = MutableStateFlow(DeleteAccountForm())
    val form: StateFlow<DeleteAccountForm> = _form.asStateFlow()

    fun setPassword(value: String) = _form.update { it.copy(password = value, error = null) }

    /** Either says what is missing, or asks. */
    fun ask() = _form.update {
        when {
            it.busy -> it
            it.password.isEmpty() -> it.copy(error = Str.deleteAccountConfirmPassword(language()))
            else -> it.copy(confirming = true, error = null)
        }
    }

    fun dismiss() = _form.update { it.copy(confirming = false) }

    fun delete() {
        val form = _form.value
        if (form.busy || form.password.isEmpty()) return
        _form.update { it.copy(busy = true, confirming = false, error = null) }
        viewModelScope.launch {
            try {
                when (val answer = api.deleteAccount(form.password)) {
                    // The password goes from memory with the account.
                    AccountDeletion.Deleted -> {
                        _form.value = DeleteAccountForm()
                        onDeleted()
                    }
                    is AccountDeletion.OwnsWorkspaces ->
                        _form.value = DeleteAccountForm(blockedBy = answer.names)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                // 400 is the server's answer to a wrong password; the field
                // is never sent empty.
                val text = if (e is ApiError.Server && e.status == 400) {
                    Str.deleteAccountWrongPassword(language())
                } else {
                    e.displayText(language())
                }
                _form.update { it.copy(busy = false, error = text) }
            }
        }
    }
}

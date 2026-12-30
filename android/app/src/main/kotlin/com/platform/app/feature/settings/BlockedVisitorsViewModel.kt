package com.platform.app.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.model.VisitorBlock
import com.platform.app.core.net.ServerApi
import com.platform.app.i18n.Language
import com.platform.app.i18n.displayText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class BlockedVisitors(
    /** Null until the first answer. */
    val blocks: List<VisitorBlock>? = null,
    /** The one being let back in. */
    val removing: String? = null,
    val error: String? = null,
)

/** Who [workspaceId] blocked, and the way back. */
class BlockedVisitorsViewModel(
    private val api: ServerApi,
    private val workspaceId: String,
    private val language: () -> Language,
) : ViewModel() {
    private val _state = MutableStateFlow(BlockedVisitors())
    val state: StateFlow<BlockedVisitors> = _state.asStateFlow()

    init { load() }

    fun load() {
        _state.update { it.copy(error = null) }
        viewModelScope.launch {
            try {
                val blocks = api.visitorBlocks(workspaceId)
                _state.update { it.copy(blocks = blocks) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                _state.update { it.copy(error = e.displayText(language())) }
            }
        }
    }

    fun unblock(block: VisitorBlock) {
        if (_state.value.removing != null) return
        _state.update { it.copy(removing = block.id, error = null) }
        viewModelScope.launch {
            try {
                api.removeVisitorBlock(block.id, workspaceId)
                _state.update { s -> s.copy(removing = null, blocks = s.blocks?.filterNot { it.id == block.id }) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                _state.update { it.copy(removing = null, error = e.displayText(language())) }
            }
        }
    }
}

package com.platform.app.feature.chat

import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import com.platform.app.core.model.CallChannels
import com.platform.app.core.model.Conversation
import com.platform.app.core.model.ReportReason
import com.platform.app.core.model.VisitorBlock
import com.platform.app.core.model.VisitorBlocksResponse
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.feature.settings.BlockedVisitorsScreen
import com.platform.app.feature.settings.BlockedVisitorsViewModel
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.displayText
import com.platform.app.ui.A11y
import com.platform.app.ui.design.AppTheme
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Blocking and reporting a visitor, which Google Play asks of an app people write to each other in. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w420dp-h1200dp")
class VisitorSafetyTest {

    @get:Rule val compose = createComposeRule()

    private val en = Language.EN
    private val json = Json { ignoreUnknownKeys = true }

    private fun row(extra: String = "") =
        json.decodeFromString<Conversation>("""{"id":"c-1","workspace_id":"ws-1","status":"open"$extra}""")

    private fun menu(conversation: Conversation, said: MutableList<String>) {
        compose.setContent {
            AppTheme(language = en) {
                ConversationMenu(
                    language = en,
                    conversation = conversation,
                    callChannels = CallChannels.NONE,
                    onOpenSheet = {},
                    onTakeOver = {},
                    onVoiceCall = {},
                    onVideoCall = {},
                    onBlock = { said += "block" },
                    onUnblock = { said += "unblock" },
                    onReport = { said += "report" },
                )
            }
        }
        compose.onNodeWithTag(A11y.CHAT_MENU).performClick()
    }

    @Test
    fun `the menu offers block and report`() {
        val said = mutableListOf<String>()
        menu(row(), said)
        compose.onNodeWithTag(A11y.CHAT_BLOCK).performClick()
        compose.onNodeWithTag(A11y.CHAT_MENU).performClick()
        compose.onNodeWithTag(A11y.CHAT_REPORT).performClick()
        assertEquals(listOf("block", "report"), said)
    }

    @Test
    fun `a blocked visitor can be let back in, and not blocked again`() {
        val said = mutableListOf<String>()
        menu(row(""","is_spam":true,"visitor_blocked_at":"2026-12-30T10:00:00Z""""), said)
        compose.onNodeWithTag(A11y.CHAT_BLOCK).assertDoesNotExist()
        compose.onNodeWithText(Str.notSpam(en)).assertDoesNotExist()
        compose.onNodeWithText(Str.unblockVisitor(en)).performClick()
        assertEquals(listOf("unblock"), said)
    }

    @Test
    fun `the address is blocked only when it is ticked`() {
        val asked = mutableListOf<Boolean>()
        compose.setContent { AppTheme(language = en) { BlockVisitorDialog(en, { asked += it }, {}) } }
        compose.onNodeWithTag(A11y.BLOCK_CONFIRM).performClick()
        compose.onNodeWithTag(A11y.BLOCK_WITH_IP).performClick()
        compose.onNodeWithTag(A11y.BLOCK_CONFIRM).performClick()
        assertEquals(listOf(false, true), asked)
    }

    @Test
    fun `a report says why, and what happened`() {
        var reason by mutableStateOf(ReportReason.HARASSMENT)
        var note by mutableStateOf("")
        compose.setContent {
            AppTheme(language = en) { ReportVisitorForm(en, reason, note, { reason = it }, { note = it }) }
        }
        compose.onNodeWithText(Str.reportReasonThreat(en)).performClick()
        compose.onNodeWithTag(A11y.REPORT_NOTE).performTextInput("They will come here.")
        assertEquals(ReportReason.THREAT, reason)
        assertEquals("They will come here.", note)
    }

    @Test
    fun `the list lets one back in`() {
        val removed = mutableListOf<String>()
        val api = object : ServerApi by SampleApi() {
            override suspend fun visitorBlocks(workspaceId: String): List<VisitorBlock> =
                json.decodeFromString<VisitorBlocksResponse>(
                    """{"blocks":[{"id":"b-1","label":"Sara","conversation_id":null,"ip_blocked":true,"blocked_by_name":"Omid","created_at":"2026-12-30T10:00:00+00:00"},{"id":"b-2","label":null}]}""",
                ).blocks
            override suspend fun removeVisitorBlock(blockId: String, workspaceId: String) { removed += blockId }
        }
        val model = BlockedVisitorsViewModel(api, "ws-1") { en }
        compose.setContent {
            val state by model.state.collectAsState()
            AppTheme(language = en) { BlockedVisitorsScreen(en, state, model::unblock, model::load) }
        }
        compose.onNodeWithText("Sara").assertIsDisplayed()
        compose.onNodeWithText(Str.unnamedVisitor(en)).assertIsDisplayed()
        compose.runOnIdle { model.unblock(model.state.value.blocks!!.first()) }
        compose.waitForIdle()
        compose.onNodeWithText("Sara").assertDoesNotExist()
        assertEquals(listOf("b-1"), removed)
    }

    @Test
    fun `the server's refusals are said in words`() {
        assertEquals(Str.visitorNotBlockable(en), ApiError.Server(409, "visitor_not_blockable").displayText(en))
        assertEquals(Str.reportUnavailable(Language.FA), ApiError.Server(404, "support_disabled").displayText(Language.FA))
    }
}

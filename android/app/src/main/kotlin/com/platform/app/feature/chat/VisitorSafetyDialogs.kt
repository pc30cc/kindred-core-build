package com.platform.app.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.window.DialogProperties
import com.platform.app.core.model.ReportReason
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.ui.A11y
import com.platform.app.ui.design.Size
import com.platform.app.ui.design.Space

/** The server takes this much of the operator's own words. */
private const val NOTE_MAX = 1000

/**
 * Asked before a visitor is blocked. Their address is an extra the operator
 * has to choose, never the default: an office or a mobile network shares one.
 */
@Composable
fun BlockVisitorDialog(language: Language, onBlock: (withIp: Boolean) -> Unit, onDismiss: () -> Unit) {
    var withIp by rememberSaveable { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(Str.blockVisitorQuestion(language)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(Str.blockVisitorExplained(language))
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(top = Space.md)
                        .heightIn(min = Size.minTouchTarget)
                        .toggleable(value = withIp, role = Role.Checkbox, onValueChange = { withIp = it })
                        .testTag(A11y.BLOCK_WITH_IP),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // The row is the control; the box only shows it.
                    Checkbox(checked = withIp, onCheckedChange = null)
                    Column(Modifier.padding(start = Space.md)) {
                        Text(Str.blockWithIp(language), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                        Text(Str.blockWithIpHint(language), style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onBlock(withIp) }, modifier = Modifier.testTag(A11y.BLOCK_CONFIRM)) {
                Text(Str.blockVisitor(language), color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(Str.cancel(language)) } },
    )
}

/** Why, and in the operator's own words: what the platform's support reads. */
@Composable
fun ReportVisitorDialog(language: Language, onReport: (ReportReason, String) -> Unit, onDismiss: () -> Unit) {
    var reason by rememberSaveable { mutableStateOf(ReportReason.HARASSMENT) }
    var note by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        // Above the keyboard: its buttons would be under it otherwise.
        modifier = Modifier.imePadding(),
        properties = DialogProperties(decorFitsSystemWindows = false),
        title = { Text(Str.reportVisitor(language)) },
        text = {
            ReportVisitorForm(language, reason, note, onReason = { reason = it }, onNote = { note = it.take(NOTE_MAX) })
        },
        confirmButton = {
            TextButton(onClick = { onReport(reason, note) }, modifier = Modifier.testTag(A11y.REPORT_SEND)) {
                Text(Str.sendReport(language))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(Str.cancel(language)) } },
    )
}

/** What the dialog asks. Apart from it, because a text field inside a dialog never comes to rest under Robolectric. */
@Composable
internal fun ReportVisitorForm(
    language: Language,
    reason: ReportReason,
    note: String,
    onReason: (ReportReason) -> Unit,
    onNote: (String) -> Unit,
) {
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Text(Str.reportVisitorExplained(language))
        Column(Modifier.padding(vertical = Space.sm).selectableGroup()) {
            ReportReason.entries.forEach { option ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Size.minTouchTarget)
                        .selectable(selected = option == reason, role = Role.RadioButton, onClick = { onReason(option) }),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = option == reason, onClick = null)
                    Text(
                        option.label(language),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(start = Space.md),
                    )
                }
            }
        }
        OutlinedTextField(
            value = note,
            onValueChange = onNote,
            label = { Text(Str.reportNote(language)) },
            minLines = 2,
            maxLines = 5,
            modifier = Modifier.fillMaxWidth().testTag(A11y.REPORT_NOTE),
        )
    }
}

private fun ReportReason.label(language: Language): String = when (this) {
    ReportReason.HARASSMENT -> Str.reportReasonHarassment(language)
    ReportReason.SPAM -> Str.reportReasonSpam(language)
    ReportReason.SEXUAL -> Str.reportReasonSexual(language)
    ReportReason.THREAT -> Str.reportReasonThreat(language)
    ReportReason.FRAUD -> Str.reportReasonFraud(language)
    ReportReason.OTHER -> Str.reportReasonOther(language)
}

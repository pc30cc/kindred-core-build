package com.platform.app.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.i18n.StrManual
import com.platform.app.ui.A11y
import com.platform.app.ui.components.FilledField
import com.platform.app.ui.components.PasswordEye
import com.platform.app.ui.components.passwordTransformation
import com.platform.app.ui.components.segmentedShape
import com.platform.app.ui.design.Size
import com.platform.app.ui.design.Space

/**
 * Removing one's own account from inside the app, as the iOS app's
 * `DeleteAccountView` does and as Google Play asks of an app people sign in
 * to. It says what goes, says what does not (the conversations: they belong
 * to the workspace), and takes the password, which is the one thing a phone
 * left on a desk does not have.
 *
 * An owner is refused by the server: their workspace would go with them. They
 * are told so, with a way to the team that hands it over.
 */
@Composable
fun DeleteAccountScreen(
    language: Language,
    form: DeleteAccountForm,
    onPasswordChange: (String) -> Unit,
    onAsk: () -> Unit,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    /** The chat with the platform's team; null where it is not offered. */
    onOpenSupport: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    var visible by rememberSaveable { mutableStateOf(false) }
    Column(
        modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = Space.lg, vertical = Space.md),
        verticalArrangement = Arrangement.spacedBy(Space.lg),
    ) {
        Text(Str.deleteAccountBody(language), style = MaterialTheme.typography.bodyLarge)
        Text(
            Str.deleteAccountKeeps(language),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Surface(color = groupColor(), shape = segmentedShape(0, 1), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(Space.lg), verticalArrangement = Arrangement.spacedBy(Space.md)) {
                if (form.blockedBy != null) {
                    Text(Str.deleteAccountOwnsTitle(language), style = MaterialTheme.typography.titleMedium)
                    Text(
                        StrManual.deleteAccountOwnsBody(
                            language,
                            form.blockedBy.joinToString(if (language == Language.FA) "، " else ", "),
                        ),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.testTag(A11y.DELETE_ACCOUNT_BLOCKED),
                    )
                    if (onOpenSupport != null) {
                        FilledTonalButton(onClick = onOpenSupport) { Text(StrAndroid.supportChat(language)) }
                    }
                } else {
                    Text(Str.deleteAccountConfirmPassword(language), style = MaterialTheme.typography.titleMedium)
                    FilledField(
                        value = form.password,
                        onValueChange = onPasswordChange,
                        label = Str.currentPassword(language),
                        enabled = !form.busy,
                        trailingIcon = { PasswordEye(visible, { visible = !visible }, language) },
                        visualTransformation = passwordTransformation(visible),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(onDone = { onAsk() }),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag(A11y.DELETE_ACCOUNT_PASSWORD)
                            .semantics { contentType = ContentType.Password },
                    )
                    if (form.error != null) {
                        Text(
                            form.error,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    // Never dead for want of a password: it says what it wants.
                    Button(
                        onClick = onAsk,
                        enabled = !form.busy,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.error,
                            contentColor = MaterialTheme.colorScheme.onError,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = Size.minTouchTarget)
                            .testTag(A11y.DELETE_ACCOUNT_SUBMIT),
                    ) { Text(Str.deleteAccountFinal(language)) }
                }
            }
        }
    }

    if (form.confirming) {
        AlertDialog(
            onDismissRequest = onDismiss,
            icon = { Icon(Icons.Outlined.Delete, contentDescription = null) },
            title = { Text(Str.deleteAccountFinal(language)) },
            text = { Text(Str.deleteAccountBody(language)) },
            confirmButton = {
                TextButton(onClick = onConfirm, modifier = Modifier.testTag(A11y.DELETE_ACCOUNT_CONFIRM)) {
                    Text(Str.deleteAccount(language), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = onDismiss) { Text(Str.cancel(language)) } },
        )
    }
}

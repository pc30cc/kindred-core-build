package com.platform.app.feature.chat

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.ui.A11y

/**
 * Asked before an operator's first "Send with AI" on this phone, and never
 * again once allowed: the button sends what they wrote, with the
 * conversation's recent messages, to a third party's AI. The privacy policy
 * says the apps ask first, and Google Play wants the asking to happen in the
 * app, before the data leaves. The iOS app's `AIConsent`.
 */
@Composable
internal fun AiConsentDialog(language: Language, onAllow: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(StrAndroid.aiConsentTitle(language)) },
        text = { Text(StrAndroid.aiConsentBody(language)) },
        confirmButton = {
            TextButton(onClick = onAllow, modifier = Modifier.testTag(A11y.AI_CONSENT_ALLOW)) {
                Text(StrAndroid.aiConsentAllow(language))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(Str.cancel(language)) } },
    )
}

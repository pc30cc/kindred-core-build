package com.platform.app.ui.components

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.platform.app.feature.auth.openInBrowser
import com.platform.app.i18n.Language
import com.platform.app.i18n.StrAndroid
import com.platform.app.ui.A11y
import com.platform.app.ui.design.Space

/**
 * The privacy policy, which Google Play wants reachable inside the app.
 *
 * A brand whose app may not lead to its site (`AppBrand.linksToWebsite`)
 * carries the text itself, as `assets/privacy-policy.txt` of its flavor,
 * and reads it here. The other opens [url], the page on its site; with
 * neither, there is nothing to show.
 */
@Composable
internal fun PrivacyPolicyLink(url: String?, language: Language, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val text = remember(context) { bundledPrivacyPolicy(context) }
    var reading by rememberSaveable { mutableStateOf(false) }
    if (text == null && url == null) return

    TextButton(
        onClick = { if (text != null) reading = true else url?.let { openInBrowser(context, it) } },
        modifier = modifier,
    ) { Text(StrAndroid.privacyPolicy(language), style = MaterialTheme.typography.labelLarge) }

    if (reading && text != null) {
        Dialog(
            onDismissRequest = { reading = false },
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
        ) { PrivacyPolicyPage(text, language) { reading = false } }
    }
}

@Composable
private fun PrivacyPolicyPage(text: String, language: Language, onBack: () -> Unit) {
    val lines = remember(text) { text.lines().map { it.trim() }.filter { it.isNotEmpty() } }
    Scaffold(
        topBar = {
            DetailTopBar(
                title = StrAndroid.privacyPolicy(language),
                backLabel = StrAndroid.back(language),
                onBack = onBack,
            )
        },
    ) { padding ->
        // The policy is one English text, whatever the app's language.
        CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
            SelectionContainer(Modifier.padding(padding)) {
                LazyColumn(
                    Modifier.fillMaxSize().testTag(A11y.PRIVACY_POLICY_TEXT),
                    contentPadding = PaddingValues(horizontal = Space.xl, vertical = Space.lg),
                    verticalArrangement = Arrangement.spacedBy(Space.md),
                ) {
                    items(lines) { line ->
                        if (line.startsWith(HEADING)) {
                            Text(line.removePrefix(HEADING), style = MaterialTheme.typography.titleMedium)
                        } else {
                            Text(line, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }
        }
    }
}

internal const val PRIVACY_POLICY_ASSET = "privacy-policy.txt"
private const val HEADING = "## "

/** The text this build carries, or null for a brand that links to its site instead. */
internal fun bundledPrivacyPolicy(context: Context): String? =
    runCatching { context.assets.open(PRIVACY_POLICY_ASSET).bufferedReader().use { it.readText() } }.getOrNull()

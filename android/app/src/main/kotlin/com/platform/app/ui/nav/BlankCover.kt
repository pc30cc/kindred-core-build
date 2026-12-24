package com.platform.app.ui.nav

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics

/**
 * [content] and, while [covered], a blank page over it: nothing under the page
 * is seen, reached by a touch, or read out by TalkBack.
 */
@Composable
internal fun BlankCover(covered: Boolean, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    Box(modifier.fillMaxSize()) {
        Box(
            Modifier.fillMaxSize().then(if (covered) Modifier.clearAndSetSemantics {} else Modifier),
            content = content,
        )
        // A Surface, which keeps touches to itself; a bare background lets them through.
        if (covered) Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {}
    }
}

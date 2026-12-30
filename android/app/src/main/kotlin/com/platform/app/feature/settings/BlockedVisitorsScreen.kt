package com.platform.app.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import com.platform.app.core.model.DateParsing
import com.platform.app.core.model.VisitorBlock
import com.platform.app.i18n.Format
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.ui.components.SegmentGap
import com.platform.app.ui.components.segmentedShape
import com.platform.app.ui.design.Size
import com.platform.app.ui.design.Space

/** The visitors a workspace blocked, each with the way back. */
@Composable
fun BlockedVisitorsScreen(
    language: Language,
    state: BlockedVisitors,
    onUnblock: (VisitorBlock) -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyColumn(
        modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = Space.lg, vertical = Space.md),
        verticalArrangement = Arrangement.spacedBy(SegmentGap),
    ) {
        item {
            Text(
                Str.blockedVisitorsBody(language),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = Space.sm).padding(bottom = Space.lg),
            )
        }
        if (state.error != null) {
            item {
                Column(Modifier.fillMaxWidth().padding(Space.sm), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(state.error, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                    if (state.blocks == null) TextButton(onClick = onRetry) { Text(Str.retry(language)) }
                }
            }
        }
        val blocks = state.blocks
        when {
            blocks == null -> if (state.error == null) {
                item { Box(Modifier.fillMaxWidth().padding(Space.xxl), Alignment.Center) { CircularProgressIndicator() } }
            }
            blocks.isEmpty() -> item {
                Text(
                    Str.noBlockedVisitors(language),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(Space.sm),
                )
            }
            else -> itemsIndexed(blocks, key = { _, block -> block.id }) { index, block ->
                Surface(color = groupColor(), shape = segmentedShape(index, blocks.size), modifier = Modifier.fillMaxWidth()) {
                    Row(
                        Modifier.heightIn(min = Size.rowMinHeight).padding(start = Space.lg, end = Space.sm, top = Space.sm, bottom = Space.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                block.label ?: Str.unnamedVisitor(language),
                                style = MaterialTheme.typography.bodyLarge,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val details = listOfNotNull(
                                block.blockedByName,
                                block.createdAt?.let(DateParsing::parse)?.let { Format.listTimestamp(it, language) },
                                Str.blockedIpToo(language).takeIf { block.ipBlocked },
                            )
                            if (details.isNotEmpty()) {
                                Text(
                                    details.joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        TextButton(onClick = { onUnblock(block) }, enabled = state.removing == null) {
                            Text(Str.unblock(language))
                        }
                    }
                }
            }
        }
    }
}

package com.platform.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.clickable
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import coil3.compose.AsyncImage
import com.platform.app.core.model.MessageAttachment
import com.platform.app.i18n.Format
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.ui.A11y
import com.platform.app.ui.design.Radius
import com.platform.app.ui.design.Size
import com.platform.app.ui.design.Space
import com.platform.app.ui.design.AppTheme
import java.time.Instant
import androidx.compose.runtime.CompositionLocalProvider

/**
 * One bubble in a transcript, whoever the transcript is with.
 *
 * Lives here rather than in the chat feature because there are two
 * transcripts — a visitor's and a colleague's — and they have to look
 * identical. Two copies of this would have drifted by the second change to
 * either: the beak, the run grouping, the width cap and the time underneath
 * are all things somebody would fix on one screen and not the other.
 *
 * What is NOT here is anything that knows what a message is. The two feeds
 * carry different types with different notions of "who sent this", so the
 * caller resolves that and hands over the answer.
 */
@Composable
fun MessageBubble(
    id: String,
    outgoing: Boolean,
    /** Last of a run from one sender: the one that gets the beak and the face. */
    endsRun: Boolean,
    /** First of a run: the one that gets the gap above it. */
    startsRun: Boolean,
    time: Instant?,
    language: Language,
    modifier: Modifier = Modifier,
    /**
     * The sender's face, drawn beside the last bubble of a run on the
     * outer side — the visitor's on the left, the operator's on the right.
     * The rest of the run keeps the column's width, so a run reads as one
     * block with one face at its foot.
     *
     * Null leaves out the column entirely, which is right for a two-party
     * thread where every message on a side is the same person and a column
     * of identical faces would be noise.
     */
    avatar: (@Composable () -> Unit)? = null,
    /**
     * Draws the content without a bubble — for a photo, which is its own
     * shape and does not need a coloured frame around it.
     */
    bare: Boolean = false,
    /**
     * Where a message that has not arrived stands ("Sending…", "Not sent", why
     * the customer's channel did not take it), shown under the bubble in place
     * of the time.
     */
    status: String? = null,
    /** Marks [status] as a problem, in the error colour. */
    statusIsError: Boolean = false,
    /** What a tap on [status] offers: Retry, Delete. Empty makes it plain text. */
    statusActions: List<Pair<String, () -> Unit>> = emptyList(),
    /**
     * Whether the time goes under the run's last bubble. False for content
     * that carries its own time inside — a colleague call's line.
     */
    showsTime: Boolean = true,
    /** What a tap on the bubble does — a call's line calling back — or null for nothing. */
    onClick: (() -> Unit)? = null,
    /** How the screen reader names [onClick]'s action. */
    onClickLabel: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = AppTheme.colors
    var actionsOpen by remember(id) { mutableStateOf(false) }
    val textDirection = LocalLayoutDirection.current

    // The operator on the right and the visitor on the left, in every
    // language — the side says who is speaking, and it says it the same way
    // whichever language the interface is in. So the row is laid out left to
    // right, and what is INSIDE a bubble gets the interface's own direction
    // back, so a Persian reply still reads from the right.
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(top = if (startsRun) Space.md else Space.xxs)
            .testTag(A11y.messageRow(id)),
        horizontalArrangement = if (outgoing) Arrangement.End else Arrangement.Start,
        verticalAlignment = Alignment.Bottom,
    ) {
        if (!outgoing && avatar != null) AvatarColumn(endsRun, lineUnder = status != null || showsTime, avatar = avatar)

        Column(
            Modifier
                .padding(horizontal = Space.sm)
                .widthIn(max = BUBBLE_MAX_WIDTH),
            horizontalAlignment = if (outgoing) Alignment.End else Alignment.Start,
        ) {
            if (bare) {
                CompositionLocalProvider(LocalLayoutDirection provides textDirection) {
                    Column(content = content)
                }
            } else {
                val shape = bubbleShape(outgoing = outgoing, startsRun = startsRun)
                Surface(
                    color = if (outgoing) colors.bubbleOutgoing else colors.bubbleIncoming,
                    contentColor = if (outgoing) colors.onBubbleOutgoing else colors.onBubbleIncoming,
                    shape = shape,
                    // Clipped first, so the ripple keeps the bubble's shape.
                    modifier = if (onClick != null) {
                        Modifier
                            .clip(shape)
                            .clickable(onClickLabel = onClickLabel, role = Role.Button, onClick = onClick)
                    } else {
                        Modifier
                    },
                ) {
                    CompositionLocalProvider(LocalLayoutDirection provides textDirection) {
                        Column(
                            Modifier.padding(horizontal = Space.lg - 2.dp, vertical = Space.sm + 2.dp),
                            content = content,
                        )
                    }
                }
            }
            if (status != null) {
                // The interface's direction back, as inside the bubble: the
                // status is a sentence in the operator's language. Laid out
                // in the row's left-to-right, a Persian «ارسال نشد. …» puts
                // its closing full stop at the front and «در حال ارسال…» its
                // ellipsis, and the Retry/Delete menu opens left-aligned.
                CompositionLocalProvider(LocalLayoutDirection provides textDirection) {
                Box {
                    Text(
                        status,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (statusIsError) MaterialTheme.colorScheme.error else colors.labelTertiary,
                        modifier = Modifier
                            .then(
                                if (statusActions.isNotEmpty()) {
                                    Modifier.clickable { actionsOpen = true }
                                } else {
                                    Modifier
                                },
                            )
                            .padding(top = Space.xxs, start = Space.xs, end = Space.xs)
                            .testTag(A11y.messageStatus(id)),
                    )
                    DropdownMenu(
                        expanded = actionsOpen,
                        onDismissRequest = { actionsOpen = false },
                        shape = RoundedCornerShape(Radius.lg),
                    ) {
                        statusActions.forEach { (label, action) ->
                            DropdownMenuItem(
                                text = { Text(label) },
                                onClick = {
                                    actionsOpen = false
                                    action()
                                },
                            )
                        }
                    }
                }
                }
            } else if (endsRun && showsTime) {
                Text(
                    Format.bubbleTime(time, language),
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.labelTertiary,
                    modifier = Modifier.padding(top = Space.xxs, start = Space.xs, end = Space.xs),
                )
            }
        }
        if (outgoing && avatar != null) AvatarColumn(endsRun, lineUnder = status != null || showsTime, avatar = avatar)
    }
    }
}

/**
 * The column a run's face sits in: the face on the run's last bubble, and
 * the same width held open on the others. Aligned to the bubble rather than
 * to the time under it, so the face sits beside what was said — or level with
 * the bubble's foot when nothing is under it ([lineUnder] false: a call's
 * line, whose time is inside).
 */
@Composable
private fun AvatarColumn(endsRun: Boolean, lineUnder: Boolean, avatar: @Composable () -> Unit) {
    Box(
        Modifier
            .padding(bottom = if (endsRun && lineUnder) Space.lg + Space.xxs else 0.dp)
            .size(Size.avatarSmall),
    ) {
        if (endsRun) avatar()
    }
}

/**
 * How wide a bubble may get.
 *
 * A fixed cap rather than a fraction of the screen: on a tablet a bubble at
 * 70% of the width is a line of text so long the eye loses its place coming
 * back, and on a phone this is already most of it.
 */
private val BUBBLE_MAX_WIDTH = 300.dp

/**
 * Keeps a transcript on its newest message while that message settles.
 *
 * `animateScrollToItem(last)` alone is not enough: a photo bubble is short
 * until its bytes arrive and decode, and then it grows by a couple of hundred
 * pixels. A scroll fired on arrival leaves the bottom of the picture under
 * the composer once the bubble grows.
 *
 * So the pin is held rather than fired once, and it is held against
 * [LazyListState.canScrollForward] rather than against any one row's height:
 * watching the last row only works while the last row is on screen, and an
 * animated scroll past rows that are still growing undershoots, stopping one
 * bubble short with no way back once that row is out of view.
 *
 * A drag is the operator taking over, and the pin lets go until the next
 * message arrives. Reading back through a thread should not be fought.
 *
 * Nor should any other way of scrolling back — a screen reader's, a
 * keyboard's, a mouse wheel's. Those are no drag; the list reports them
 * through nested scrolling, and reports neither this pin's own scroll nor a
 * row that grows. So the connection returned here has to be on the list:
 * `Modifier.nestedScroll(…)`.
 *
 * [newestKey] is the newest row's key, never only the count: a thread the
 * server answers with its newest N messages stays at N rows for good.
 */
@Composable
fun rememberStickToNewest(listState: LazyListState, rowCount: Int, newestKey: Any?): NestedScrollConnection {
    var pinned by remember { mutableStateOf(true) }
    val readingBack = remember {
        object : NestedScrollConnection {
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (consumed.y > 0f) pinned = false
                return Offset.Zero
            }
        }
    }

    LaunchedEffect(listState) {
        listState.interactionSource.interactions.collect { interaction ->
            if (interaction is DragInteraction.Start) pinned = false
        }
    }
    // A new message re-pins: it is the thing the operator is waiting for.
    // Keyed on the newest row, not the count, because the screen can put an
    // earlier page in front (the chat): those rows are not new messages, and
    // re-pinning on them would throw the operator back to the bottom while
    // they read up.
    LaunchedEffect(newestKey) { pinned = true }

    LaunchedEffect(listState, rowCount, pinned) {
        if (rowCount == 0 || !pinned) return@LaunchedEffect
        // Flips to true whenever the content grows past the viewport —
        // which is exactly when a bubble has finished decoding a photo — and
        // to false once there is nothing below. Two states, so this runs
        // twice per growth rather than on every frame.
        snapshotFlow { listState.canScrollForward }.collect { more ->
            // Asked again: a scroll back lets go of the pin and makes this
            // true in the same step.
            if (more && pinned) listState.scrollToItem(rowCount - 1, PAST_THE_END)
        }
    }
    return readingBack
}

/**
 * Keeps the operator's place when an earlier page is put in front of the
 * transcript: the row that was first on screen stays where it was, and the
 * new rows are above it, out of view until the operator scrolls up.
 *
 * A lazy list keyed by row already keeps its first visible row on an insert
 * before it; this holds that line explicitly — only when the first key of
 * the list changed and the row that was first on screen is still there —
 * so it does not depend on that, and does nothing on any other change.
 */
@Composable
fun KeepPositionOnPrepend(listState: LazyListState, keys: List<Any>) {
    var held by remember { mutableStateOf<Pair<Any, Int>?>(null) }
    var firstKey by remember { mutableStateOf<Any?>(null) }
    LaunchedEffect(keys) {
        val anchor = held
        val prepended = firstKey != null && keys.firstOrNull() != firstKey
        firstKey = keys.firstOrNull()
        if (anchor != null && prepended) {
            val at = keys.indexOf(anchor.first)
            if (at > 0 && at != listState.firstVisibleItemIndex) listState.scrollToItem(at, anchor.second)
        }
        snapshotFlow { listState.firstVisibleItemIndex to listState.firstVisibleItemScrollOffset }
            .collect { (index, offset) -> held = keys.getOrNull(index)?.let { it to offset } }
    }
}

/**
 * An offset far beyond any viewport, so the list clamps at its own end.
 *
 * `scrollToItem` puts a row's top this far above the viewport top; a lazy
 * list refuses to scroll past its content, so the result is "the very
 * bottom" without having to measure what the bottom is.
 */
private const val PAST_THE_END = 100_000

/**
 * The date above the first message of a day.
 *
 * Shared for the same reason the bubble is: a transcript that says «دیروز»
 * on one screen and «Yesterday» on another is one formatter away from being
 * two formatters.
 */
@Composable
fun DayHeader(instant: Instant, language: Language) {
    Box(
        Modifier.fillMaxWidth().padding(vertical = Space.md),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            shape = RoundedCornerShape(Radius.pill),
        ) {
            Text(
                Format.dayHeader(instant, language),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = Space.lg, vertical = Space.xs + 2.dp),
            )
        }
    }
}

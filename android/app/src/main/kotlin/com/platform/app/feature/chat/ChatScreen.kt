package com.platform.app.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import coil3.compose.AsyncImage
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.platform.app.core.media.AttachmentDiskCache
import com.platform.app.core.media.AttachmentSource
import com.platform.app.core.media.LoaderAttachmentSource
import com.platform.app.core.model.Conversation
import com.platform.app.core.model.Message
import com.platform.app.core.model.MessageAttachment
import com.platform.app.core.model.SayNowVoice
import com.platform.app.core.model.SenderType
import com.platform.app.core.sync.UnsentFile
import com.platform.app.i18n.ChannelDelivery
import com.platform.app.i18n.Format
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.i18n.SystemMessage
import com.platform.app.ui.A11y
import com.platform.app.ui.components.Avatar
import com.platform.app.ui.components.Glyph
import com.platform.app.ui.design.Size
import com.platform.app.ui.components.AttachmentView
import com.platform.app.ui.components.KeepPositionOnPrepend
import com.platform.app.ui.components.rememberStickToNewest
import com.platform.app.ui.components.DayHeader
import com.platform.app.ui.components.MessageBubble
import com.platform.app.ui.components.bidiContent
import com.platform.app.ui.design.Space
import com.platform.app.ui.design.AppTheme
import java.time.Instant
import java.time.ZoneId
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.rememberCoroutineScope
import com.platform.app.ui.components.EmptyState
import com.platform.app.ui.components.LoadingIndicator
import com.platform.app.ui.design.Motion
import com.platform.app.ui.design.AppType
import kotlinx.coroutines.launch
import com.platform.app.ui.components.avatarKey
import com.platform.app.ui.components.sharedElement
import androidx.compose.ui.unit.Dp
import com.platform.app.core.model.VisitorProfile
import com.platform.app.ui.components.OperatorAvatar
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import com.platform.app.ui.design.Radius
import com.platform.app.ui.components.ChannelLabel
import com.platform.app.ui.components.ConversationChannel
import com.platform.app.ui.components.AiAvatar

sealed interface ChatState {
    data object Loading : ChatState
    data class Loaded(val messages: List<Message>) : ChatState
    data class Failed(val message: String) : ChatState
}

/**
 * One conversation, and the field to answer it in.
 *
 * Two things here are the Android answers to problems the iOS app records at
 * length, and both are one line rather than the sagas they are there.
 *
 * The transcript follows the keyboard: `imePadding()` is the whole of it,
 * where `PinnedScrollView.swift` needs a frame notification, a settle loop and
 * a safe-area argument because SwiftUI reports the keyboard as a safe area.
 *
 * And a bubble sits on the right side for the operator in every language,
 * because `Arrangement.End` resolves against the layout direction — so a
 * Persian transcript mirrors with no conditional at all, the bubbles' tight
 * corners included; see [com.platform.app.ui.components.bubbleShape].
 */
@Composable
fun ChatScreen(
    state: ChatState,
    language: Language,
    onSend: (String) -> Unit,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    conversation: Conversation? = null,
    draft: String = "",
    onDraftChange: (String) -> Unit = {},
    sending: Boolean = false,
    capabilities: ComposerCapabilities = ComposerCapabilities.NONE,
    canUseShortcuts: Boolean = false,
    sayNowVoice: SayNowVoice? = null,
    onSayNowVoiceChange: (SayNowVoice) -> Unit = {},
    /**
     * Whether the words in the box can go as they stand; it says what is
     * wrong with them otherwise. A file or a voice note goes with them, so
     * it is asked before one is picked or recorded.
     */
    draftMayGo: () -> Boolean = { true },
    onAttachPhoto: () -> Unit = {},
    onAttachFile: () -> Unit = {},
    onOpenShortcuts: () -> Unit = {},
    onStartRecording: () -> Unit = {},
    recordingSeconds: Int? = null,
    onDiscardRecording: () -> Unit = {},
    onFinishRecording: () -> Unit = {},
    /** A finished recording waiting in the composer to be heard and sent. */
    recorded: RecordedVoice? = null,
    onSendRecorded: () -> Unit = {},
    onDiscardRecorded: () -> Unit = {},
    /** A file that did not reach the server, waiting in the composer to be sent again or thrown away. */
    unsentFile: UnsentFile? = null,
    onRetryFile: () -> Unit = {},
    onDiscardFile: () -> Unit = {},
    header: (@Composable () -> Unit)? = null,
    /**
     * Fetches an attachment's bytes.
     *
     * A loader rather than a URL because the endpoint is authenticated: a
     * plain `https://…/file` handed to an image library is a request with no
     * Authorization header, which comes back 401 and renders as a broken
     * picture. Passing the function also keeps this screen testable without a
     * network.
     */
    loadAttachment: (suspend (String) -> ByteArray?)? = null,
    /**
     * The real attachment source — memory, the scoped disk cache, then the
     * network, on demand. Wins over [loadAttachment] when both are given.
     */
    attachments: AttachmentSource? = null,
    /** Sends an unsent message again, with the key it was minted with. */
    onRetry: (Message) -> Unit = {},
    /** Takes an unsent message out of the thread. */
    onDiscard: (Message) -> Unit = {},
    /** Earlier messages exist before the ones shown (docs/operations/THREAD_PAGING_APPS.md). */
    canLoadEarlier: Boolean = false,
    /** The page before is being read. */
    loadingEarlier: Boolean = false,
    /** Reads the page before; called when the top of the transcript comes into view. */
    onLoadEarlier: () -> Unit = {},
    /** The last page before could not be read: none is asked for until the operator scrolls to the top again. */
    earlierFailed: Boolean = false,
    /** The top of the transcript came into view, or went out of it. */
    onTopMoved: () -> Unit = {},
    /**
     * What is known about the visitor's device and where they are — the same
     * facts the inbox row draws its face from, so the face in the bar and
     * beside the visitor's messages is the one the operator just tapped.
     */
    visitor: VisitorProfile? = null,
    /** Opens the visitor as a contact — from their face or name in the bar, or their face in the thread. */
    onOpenVisitor: (() -> Unit)? = null,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val source = attachments ?: remember(loadAttachment, context) {
        loadAttachment?.let {
            LoaderAttachmentSource(it, java.io.File(context.cacheDir, "${AttachmentDiskCache.DIRECTORY}/transient"))
        }
    }
    Column(modifier.fillMaxSize().imePadding()) {
        if (onBack != null) {
            ChatTopBar(
                language = language,
                title = conversation?.let {
                    Format.contactName(
                        name = it.contact?.name,
                        email = it.contact?.email,
                        visitorCode = it.contact?.visitorCode,
                        language = language,
                    )
                },
                avatarUrl = conversation?.contact?.avatarUrl,
                visitor = visitor,
                channel = conversation?.let { ConversationChannel.of(it) },
                channelPlatform = ConversationChannel.clientPlatform(conversation),
                onOpenVisitor = onOpenVisitor,
                sharedKey = conversation?.id?.let(::avatarKey),
                onBack = onBack,
                actions = header,
            )
        }

        Box(Modifier.weight(1f)) {
            when (state) {
                is ChatState.Loading -> Box(Modifier.fillMaxSize(), Alignment.Center) {
                    LoadingIndicator()
                }

                is ChatState.Failed -> Box(Modifier.fillMaxSize(), Alignment.Center) {
                    EmptyState(
                        icon = Icons.Outlined.Info,
                        title = state.message,
                        body = null,
                    )
                }

                is ChatState.Loaded -> if (state.messages.isEmpty()) {
                    Box(Modifier.fillMaxSize(), Alignment.Center) {
                        EmptyState(
                            icon = Icons.Outlined.Email,
                            title = Str.chatEmpty(language),
                            body = null,
                        )
                    }
                } else {
                    Transcript(
                        messages = state.messages,
                        language = language,
                        source = source,
                        onRetry = onRetry,
                        onDiscard = onDiscard,
                        canLoadEarlier = canLoadEarlier,
                        loadingEarlier = loadingEarlier,
                        onLoadEarlier = onLoadEarlier,
                        earlierFailed = earlierFailed,
                        onTopMoved = onTopMoved,
                        visitorFace = { size ->
                            VisitorFace(
                                conversation,
                                visitor,
                                language,
                                size,
                                modifier = if (onOpenVisitor != null) {
                                    Modifier.clip(CircleShape).clickable(
                                        onClickLabel = StrAndroid.openContact(language),
                                        onClick = onOpenVisitor,
                                    )
                                } else {
                                    Modifier
                                },
                            )
                        },
                    )
                }
            }
        }

        Composer(
            language = language,
            draft = draft,
            onDraftChange = onDraftChange,
            capabilities = capabilities,
            sending = sending,
            onSend = { onSend(draft) },
            onAttachPhoto = { if (draftMayGo()) onAttachPhoto() },
            onAttachFile = { if (draftMayGo()) onAttachFile() },
            onOpenShortcuts = onOpenShortcuts,
            onStartRecording = { if (draftMayGo()) onStartRecording() },
            sayNowVoice = sayNowVoice,
            onSayNowVoiceChange = onSayNowVoiceChange,
            canUseShortcuts = canUseShortcuts,
            recordingSeconds = recordingSeconds,
            onDiscardRecording = onDiscardRecording,
            onFinishRecording = onFinishRecording,
            recorded = recorded,
            onSendRecorded = onSendRecorded,
            onDiscardRecorded = onDiscardRecorded,
            unsentFile = unsentFile,
            onRetryFile = onRetryFile,
            onDiscardFile = onDiscardFile,
            modifier = Modifier.navigationBarsPadding(),
        )
    }
}

/**
 * One row of the transcript, already decided.
 *
 * Grouping is worked out once, when the list changes, rather than per row
 * during layout: a `LazyColumn` asks its items for content in an order nobody
 * controls, so a row that needed to look at its neighbours would be looking at
 * whatever happened to be composed.
 */
private data class TranscriptRow(
    val message: Message,
    /** A date header goes above this row. */
    val dayHeader: Instant?,
    /** The last of a run from one sender — the one that gets the beak and the face. */
    val endsRun: Boolean,
    /** The first of a run — the one that gets the gap above it. */
    val startsRun: Boolean,
)

private fun layout(messages: List<Message>): List<TranscriptRow> {
    val zone = ZoneId.systemDefault()
    // Each message's own day, worked out once. A row compares its day with
    // both neighbours', and doing the time-zone conversion per comparison
    // would be four of them a row — for the whole transcript, in
    // composition, on every message that arrives or is confirmed. A long
    // thread would jank.
    val days = messages.map { it.createdAt?.atZone(zone)?.toLocalDate() }
    return messages.mapIndexed { index, message ->
        val previous = messages.getOrNull(index - 1)
        val next = messages.getOrNull(index + 1)
        val day = days[index]
        val previousDay = days.getOrNull(index - 1)
        val nextDay = days.getOrNull(index + 1)

        val sameDayAsPrevious = previousDay != null && day != null && previousDay == day

        TranscriptRow(
            message = message,
            dayHeader = if (sameDayAsPrevious) null else message.createdAt,
            // A day header between two messages ends the run above it too:
            // the face belongs at the foot of each day's run, not only the
            // last one.
            // Two colleagues answering in turn are two runs, each with its
            // own face — the type alone would make them one.
            endsRun = next == null || next.senderType != message.senderType ||
                (message.senderType == SenderType.AGENT && next.senderId != message.senderId) ||
                next.senderType == SenderType.SYSTEM ||
                (nextDay != null && day != null && nextDay != day),
            startsRun = previous == null || previous.senderType != message.senderType ||
                (message.senderType == SenderType.AGENT && previous.senderId != message.senderId) ||
                !sameDayAsPrevious,
        )
    }
}

@Composable
private fun Transcript(
    messages: List<Message>,
    language: Language,
    source: AttachmentSource?,
    onRetry: (Message) -> Unit,
    onDiscard: (Message) -> Unit,
    canLoadEarlier: Boolean,
    loadingEarlier: Boolean,
    onLoadEarlier: () -> Unit,
    earlierFailed: Boolean,
    onTopMoved: () -> Unit,
    visitorFace: @Composable (Dp) -> Unit,
) {
    val listState = rememberLazyListState()
    val rows = remember(messages) { layout(messages) }
    val keys = remember(rows) { rows.map { it.message.stableKey } }

    // A transcript opens on its newest message, not its oldest, and stays
    // there while that message settles — see [rememberStickToNewest]. Only a new
    // newest message re-pins it: an earlier page put in front does not.
    val readingBack = rememberStickToNewest(listState, rows.size, newestKey = keys.lastOrNull())
    // An earlier page put in front leaves the operator where they were reading.
    KeepPositionOnPrepend(listState, keys)
    // The top in view after the operator scrolled up (or a thread that fits
    // on screen): read the page before. Never on the first frames, while the
    // pin is still taking the transcript to its newest message.
    val atTop by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            // Laid out (before the first measure nothing can scroll, which is not "fits").
            val laidOut = info.visibleItemsInfo.isNotEmpty()
            val fits = laidOut && info.visibleItemsInfo.first().index == 0 &&
                info.visibleItemsInfo.last().index == info.totalItemsCount - 1 && !listState.canScrollForward
            laidOut && listState.firstVisibleItemIndex <= 1 && (listState.lastScrolledBackward || fits)
        }
    }
    // Once per arrival at the top when a page fails: the failure ends the
    // asking, and scrolling to the top again is what allows it again.
    LaunchedEffect(atTop) { onTopMoved() }
    LaunchedEffect(atTop, canLoadEarlier, loadingEarlier, earlierFailed, rows.size) {
        if (atTop && canLoadEarlier && !loadingEarlier && !earlierFailed) onLoadEarlier()
    }

    Box(Modifier.fillMaxSize()) {
    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize().nestedScroll(readingBack).testTag(A11y.CHAT_TRANSCRIPT),
        contentPadding = PaddingValues(horizontal = Space.md, vertical = Space.lg),
    ) {
        // The local id, not the server's: a message sent from here keeps its
        // key when the server confirms it, so the bubble is not recreated
        // (and does not flicker) the moment it gets its real id.
        items(rows.size, key = { rows[it].message.stableKey }) { index ->
            val row = rows[index]
            row.dayHeader?.let { DayHeader(it, language) }
            if (row.message.senderType == SenderType.SYSTEM) {
                SystemRow(row.message, language)
            } else {
                val message = row.message
                // The server has it, and the customer's channel did not take it.
                val undelivered = if (message.senderType.isOutgoing) {
                    ChannelDelivery.failureText(message.metadata, language)
                } else {
                    null
                }
                MessageBubble(
                    id = message.id,
                    outgoing = message.senderType.isOutgoing,
                    endsRun = row.endsRun,
                    startsRun = row.startsRun,
                    time = message.createdAt,
                    language = language,
                    // The visitor's face on their side, the sender's own on
                    // ours: an operator's photo, or the quiet circle while it
                    // loads or when there is none — never initials.
                    avatar = when {
                        // The assistant: the workspace's logo for it, or
                        // the app's own AI face — never an empty circle.
                        message.senderType == SenderType.AI || message.senderType == SenderType.BOT -> {
                            { AiAvatar(imageUrl = message.senderAvatar, size = Size.avatarSmall) }
                        }
                        message.senderType.isOutgoing -> {
                            { OperatorAvatar(imageUrl = message.senderAvatar, size = Size.avatarSmall) }
                        }
                        else -> {
                            { visitorFace(Size.avatarSmall) }
                        }
                    },
                    // A photo on its own is its own shape; a coloured frame
                    // around it adds nothing but a border.
                    bare = message.isAttachmentOnly &&
                        message.attachments.orEmpty().all { it.resolvedKind == MessageAttachment.Kind.IMAGE },
                    status = when (message.delivery) {
                        Message.Delivery.SENT -> undelivered
                        Message.Delivery.PENDING -> StrAndroid.messageSending(language)
                        Message.Delivery.FAILED -> StrAndroid.messageNotSent(language)
                    },
                    statusIsError = message.delivery == Message.Delivery.FAILED ||
                        (message.delivery == Message.Delivery.SENT && undelivered != null),
                    statusActions = if (message.delivery == Message.Delivery.FAILED) {
                        listOf(
                            Str.retry(language) to { onRetry(message) },
                            StrAndroid.discardMessage(language) to { onDiscard(message) },
                        )
                    } else {
                        emptyList()
                    },
                ) {
                    message.attachments?.forEach {
                        AttachmentView(attachment = it, language = language, source = source)
                    }
                    if (message.body.isNotBlank()) {
                        Text(
                            message.body,
                            // A visitor writes in whatever language they
                            // like, inside a transcript laid out in the
                            // operator's. Without this, a Turkish sentence
                            // in a Persian transcript gets its full stop
                            // moved to the front — the inbox rows need the
                            // same.
                            // No fillMaxWidth: a bubble hugs its text, and
                            // stretching the Text would stretch every bubble
                            // to the 300dp cap.
                            style = MaterialTheme.typography.bodyLarge.bidiContent(),
                        )
                    }
                }
            }
        }
    }

    JumpToLatest(
        visible = listState.canScrollForward,
        language = language,
        onClick = { listState.animateScrollToItem(rows.lastIndex.coerceAtLeast(0)) },
        modifier = Modifier.align(Alignment.BottomEnd).padding(Space.lg),
    )
    // Over the list, not in it: an item at the top would move the rows under
    // the operator as it comes and goes.
    if (loadingEarlier) {
        LoadingIndicator(
            size = 32.dp,
            modifier = Modifier.align(Alignment.TopCenter).padding(top = Space.sm).testTag(A11y.CHAT_LOADING_EARLIER),
        )
    }
    }
}

/**
 * Back to the newest message, when the operator has scrolled up to read.
 *
 * Only while there is something below: at the bottom of the thread the
 * button would be a way of going where you already are.
 */
@Composable
private fun JumpToLatest(
    visible: Boolean,
    language: Language,
    onClick: suspend () -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    AnimatedVisibility(
        visible = visible,
        enter = scaleIn(Motion.fastSpatial()) + fadeIn(Motion.effects()),
        exit = scaleOut(Motion.fastSpatial()) + fadeOut(Motion.fastEffects()),
        modifier = modifier,
    ) {
        SmallFloatingActionButton(
            onClick = { scope.launch { onClick() } },
            containerColor = MaterialTheme.colorScheme.secondaryContainer,
            contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
        ) {
            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = StrAndroid.jumpToLatest(language))
        }
    }
}

@Composable
private fun SystemRow(message: Message, language: Language) {
    // A platform-support conversation opens with who is asking: a card, not a line.
    RequesterCard.parse(message.metadata)?.let { card ->
        RequesterCardView(card, language, Modifier.testTag(A11y.messageRow(message.id)))
        return
    }
    val text = SystemMessage.text(message.metadata, language) ?: message.body
    if (text.isBlank()) return
    Box(
        Modifier
            .fillMaxWidth()
            .padding(vertical = Space.sm)
            .testTag(A11y.messageRow(message.id)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text,
            style = MaterialTheme.typography.bodySmall,
            color = AppTheme.colors.labelTertiary,
            textAlign = TextAlign.Center,
        )
    }
}

/**
 * The conversation's header: back, the visitor's face and name, and the
 * conversation's own menu. The face is the same one the inbox row showed, so
 * the eye keeps hold of who this is while the screen changes under it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChatTopBar(
    language: Language,
    title: String?,
    avatarUrl: String?,
    onBack: () -> Unit,
    actions: (@Composable () -> Unit)?,
    visitor: VisitorProfile? = null,
    /** Where the visitor is writing from; shown under their name. */
    channel: String? = null,
    /** For a support conversation, the app it was written from. */
    channelPlatform: String? = null,
    onOpenVisitor: (() -> Unit)? = null,
    sharedKey: String? = null,
) {
    TopAppBar(
        title = {
            if (title != null) {
                // The face and the name are one target: either opens the
                // visitor's contact page.
                Row(
                    modifier = if (onOpenVisitor != null) {
                        Modifier
                            .clip(RoundedCornerShape(Radius.pill))
                            .clickable(
                                onClickLabel = StrAndroid.openContact(language),
                                onClick = onOpenVisitor,
                            )
                            .padding(end = Space.sm)
                            .testTag(A11y.CHAT_OPEN_VISITOR)
                    } else {
                        Modifier
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // The face from the inbox row, carried up into the bar.
                    Avatar(
                        name = title,
                        imageUrl = avatarUrl,
                        size = 40.dp,
                        os = visitor?.device?.os,
                        device = visitor?.device?.device,
                        countryCode = visitor?.geo?.countryCode,
                        modifier = if (sharedKey != null) Modifier.sharedElement(sharedKey) else Modifier,
                    )
                    Column(Modifier.padding(start = Space.md)) {
                        Text(
                            title,
                            style = AppType.titleMediumEmphasized.bidiContent(),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        // The channel under the name, as the console's
                        // header shows it: an operator switching between a
                        // Telegram thread and a website chat answers each
                        // in its own register.
                        if (channel != null) {
                            ChannelLabel(
                                key = channel,
                                language = language,
                                platform = channelPlatform,
                                compact = true,
                                modifier = Modifier.padding(top = 2.dp),
                            )
                        }
                    }
                }
            }
        },
        navigationIcon = {
            IconButton(onClick = onBack) {
                Icon(
                    // AutoMirrored: a back arrow points the way you came, and
                    // in Persian that is the other way.
                    Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = StrAndroid.back(language),
                )
            }
        },
        actions = { actions?.invoke() },
        colors = TopAppBarDefaults.topAppBarColors(
            containerColor = MaterialTheme.colorScheme.surface,
            scrolledContainerColor = MaterialTheme.colorScheme.surfaceContainer,
        ),
    )
}

/** The visitor's face — the inbox row's, at any size. */
@Composable
private fun VisitorFace(
    conversation: Conversation?,
    visitor: VisitorProfile?,
    language: Language,
    size: Dp,
    modifier: Modifier = Modifier,
) {
    Avatar(
        modifier = modifier,
        name = conversation?.contact?.let {
            Format.contactName(name = it.name, email = it.email, visitorCode = it.visitorCode, language = language)
        }.orEmpty(),
        imageUrl = conversation?.contact?.avatarUrl,
        size = size,
        os = visitor?.device?.os,
        device = visitor?.device?.device,
        countryCode = visitor?.geo?.countryCode,
    )
}

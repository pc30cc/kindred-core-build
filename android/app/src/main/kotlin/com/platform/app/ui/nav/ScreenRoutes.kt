package com.platform.app.ui.nav

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.platform.app.feature.chat.AiConsentDialog
import com.platform.app.feature.chat.ChatScreen
import com.platform.app.feature.contacts.ContactDetailScreen
import com.platform.app.feature.contacts.ContactsScreen
import com.platform.app.feature.contacts.ContactsViewModel
import com.platform.app.feature.inbox.InboxScreen
import com.platform.app.feature.inbox.InboxState
import com.platform.app.i18n.Language
import com.platform.app.i18n.Format
import androidx.activity.compose.rememberLauncherForActivityResult
import android.os.Build
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TopAppBar
import androidx.compose.ui.platform.LocalContext
import com.platform.app.feature.settings.AccountViewModel
import com.platform.app.feature.settings.ProfileScreen
import com.platform.app.feature.settings.DeleteAccountScreen
import com.platform.app.feature.settings.DeleteAccountViewModel
import com.platform.app.feature.settings.SecurityScreen
import com.platform.app.i18n.StrAndroid
import androidx.compose.material3.Snackbar
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import com.platform.app.feature.settings.NotificationsScreen
import com.platform.app.feature.settings.NotificationsViewModel
import com.platform.app.feature.settings.SystemNotificationPermission
import com.platform.app.core.media.AttachmentRules
import com.platform.app.core.model.MobileAppConfig
import com.platform.app.core.model.CallChannel
import com.platform.app.core.model.CallChannels
import com.platform.app.core.model.CannedText
import com.platform.app.core.model.Entitlements
import com.platform.app.core.model.allowsTeamCall
import com.platform.app.core.model.InboxFilter
import com.platform.app.feature.chat.CannedResponsePicker
import com.platform.app.feature.chat.ChatSheet
import com.platform.app.feature.chat.ChatViewModel
import com.platform.app.feature.chat.ComposerCapabilities
import com.platform.app.feature.chat.ConversationMenu
import com.platform.app.feature.chat.NotesSheet
import com.platform.app.feature.chat.PrioritySheet
import com.platform.app.feature.chat.StatusSheet
import com.platform.app.feature.chat.TagsSheet
import com.platform.app.feature.chat.TransferSheet
import com.platform.app.feature.team.ColleaguesScreen
import com.platform.app.feature.team.ColleaguesViewModel
import com.platform.app.feature.team.TeamThreadScreen
import com.platform.app.feature.team.TeamThreadViewModel
import com.platform.app.feature.chat.Composer
import com.platform.app.ui.components.SearchState
import com.platform.app.ui.components.DetailTopBar
import androidx.compose.ui.graphics.Color
import com.platform.app.feature.settings.settingsPageColor
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.TextButton
import com.platform.app.feature.email.EmailInboxScreen
import com.platform.app.feature.email.EmailInboxViewModel
import com.platform.app.feature.email.EmailThreadScreen
import com.platform.app.feature.email.EmailThreadViewModel
import com.platform.app.ui.components.LatinText
import com.platform.app.ui.components.PlainComposer
import com.platform.app.ui.components.rowTextAlign
import com.platform.app.ui.design.AppTheme
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.LocalContentColor
import androidx.compose.foundation.layout.Column
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.ui.platform.testTag
import com.platform.app.ui.A11y
import com.platform.app.feature.promo.PromoBanner
import com.platform.app.feature.promo.PromotionCenter
import com.platform.app.feature.call.CallScreen
import com.platform.app.feature.call.CallSession
import com.platform.app.feature.call.LiveKitRoom
import com.platform.app.feature.call.ServiceCallForeground
import com.platform.app.ui.design.Space
import android.content.pm.PackageManager
import androidx.compose.runtime.DisposableEffect
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.platform.app.feature.chat.rememberVoiceNotes
import com.platform.app.i18n.Str
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewmodel.compose.viewModel
import com.platform.app.BuildConfig
import com.platform.app.core.net.ServerApi
import com.platform.app.feature.settings.AccountHeader
import com.platform.app.feature.settings.SettingsScreen
import com.platform.app.feature.settings.SettingsViewModel
import com.platform.app.ui.Session
import com.platform.app.ui.AppState
import com.platform.app.ui.liveLanguage
import com.platform.app.feature.inbox.InboxViewModel
import com.platform.app.feature.inbox.TeamUnread
import com.platform.app.ui.components.EmptyState
import com.platform.app.ui.components.bidiContent
import com.platform.app.ui.components.rememberSearchState
import com.platform.app.LocalAppGraph
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import androidx.lifecycle.compose.LifecycleStartEffect
import com.platform.app.core.cache.CacheScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.shape.RoundedCornerShape
import com.platform.app.ui.design.Radius
import com.platform.app.core.model.Contact
import com.platform.app.ui.components.OperatorAvatar
import androidx.compose.ui.unit.dp
import com.platform.app.feature.email.EmailReplyMode
import com.platform.app.feature.email.EmailComposeViewModel
import com.platform.app.feature.email.EmailComposeScreen
import com.platform.app.core.model.EmailAttachmentView
import com.platform.app.core.model.EmailMailbox
import com.platform.app.i18n.StrEmail
import com.platform.app.ui.components.AttachmentFiles
import com.platform.app.ui.components.Glyph
import com.platform.app.ui.components.OPEN_LEASE_MS
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.AlertDialog
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.activity.compose.BackHandler
import com.platform.app.feature.call.activeStage
import kotlinx.coroutines.flow.stateIn
import androidx.lifecycle.viewModelScope
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Surface
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.rememberDrawerState
import com.platform.app.core.model.EmailMailFolder
import com.platform.app.feature.email.EmailFolderDrawer
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import androidx.compose.foundation.layout.size
import com.platform.app.core.sync.TeamSignal
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import android.content.ActivityNotFoundException
import androidx.activity.result.ActivityResultLauncher
import com.platform.app.feature.chat.BlockVisitorDialog
import com.platform.app.feature.chat.ReportVisitorDialog
import com.platform.app.feature.settings.AvailabilityState
import com.platform.app.feature.settings.BlockedVisitorsScreen
import com.platform.app.feature.settings.BlockedVisitorsViewModel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.runBlocking
import com.platform.app.feature.team.followTeam
import com.platform.app.feature.team.TEAM_LIST_POLL_MS

/**
 * The screens, as the navigation graph sees them.
 *
 * A "route" here is the thin piece that takes what the graph knows — an id
 * from the URL, the callbacks that move to the next place — and hands the
 * screen what it actually needs. The screens themselves stay unaware that
 * navigation exists, which is what keeps them previewable and testable
 * without a NavController.
 */

@Composable
fun InboxRoute(
    appState: AppState,
    conversations: InboxViewModel,
    language: Language,
    onOpenConversation: (String) -> Unit,
    /** The colleagues' chats, drawn in the inbox when Colleagues is the inbox chosen. */
    colleagues: ColleaguesViewModel,
    /** A colleague's thread, opened from those chats. */
    onOpenTeamThread: (String) -> Unit,
    /** Opens the mailbox — the given one (`gmail`, `yahoo`), or null for the one last shown. */
    onOpenEmail: (String?) -> Unit,
    promotions: PromotionCenter,
    /** Nothing opened from it is in front, or beside it: see [Navigator.inboxInFront]. */
    inFront: Boolean,
    bottomInset: Dp,
    /**
     * The colleagues' unread threads and messages, read by the shell for the
     * Inbox tab's badge; null leaves the count and the dot off.
     */
    teamUnread: TeamUnread? = null,
    /** The workspace's connected mailboxes and their unread threads, watched by the shell. */
    mailboxes: List<EmailMailbox> = emptyList(),
    emailUnread: Int = 0,
) {
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val plan by appState.entitlements.collectAsStateWithLifecycle()
    val access by appState.access.collectAsStateWithLifecycle()
    val inbox by conversations.state.collectAsStateWithLifecycle()
    val filter by conversations.filter.collectAsStateWithLifecycle()
    val counts by conversations.counts.collectAsStateWithLifecycle()
    val channels by conversations.channels.collectAsStateWithLifecycle()
    val channel by conversations.channel.collectAsStateWithLifecycle()
    val intel by conversations.intel.collectAsStateWithLifecycle()
    val refreshing by conversations.refreshing.collectAsStateWithLifecycle()
    val syncProblem by conversations.syncProblem.collectAsStateWithLifecycle()
    val openUnread by conversations.openUnread.collectAsStateWithLifecycle()
    val colleaguesShown by conversations.colleaguesShown.collectAsStateWithLifecycle()
    val session by appState.session.collectAsStateWithLifecycle()

    // Closing the field on a queue change is the same rule the view model
    // applies to the terms: a search box left open over a list it no longer
    // describes is worse than no search box. Another workspace is another
    // list, too — and its model's terms are cleared by `bind`. The colleagues
    // are another list as well.
    val search = rememberSearchState(resetOn = "${filter.name}|${workspace?.id}|$colleaguesShown")
    // snapshotFlow rather than reading `search.text` here: a keystroke should
    // recompose the field and the list, not this whole route. The terms go
    // to whichever list is on screen.
    LaunchedEffect(search, colleaguesShown) {
        snapshotFlow { search.text }.collect(if (colleaguesShown) colleagues::setQuery else conversations::setQuery)
    }

    // The colleagues' chats, read and kept current while they are the inbox
    // on screen — as their list did when it was a screen of its own.
    val colleagueState by colleagues.state.collectAsStateWithLifecycle()
    val colleaguesRefreshing by colleagues.refreshing.collectAsStateWithLifecycle()
    LaunchedEffect(workspace?.id, colleaguesShown) {
        if (colleaguesShown) workspace?.let { colleagues.bind(it.id) }
    }
    val teamSignals = rememberTeamSignals()
    val listLifecycle = LocalLifecycleOwner.current
    LaunchedEffect(workspace?.id, colleaguesShown, listLifecycle, teamSignals) {
        val id = workspace?.id ?: return@LaunchedEffect
        if (!colleaguesShown) return@LaunchedEffect
        listLifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            colleagues.followWhileVisible(id, teamSignals)
        }
    }

    LaunchedEffect(workspace?.id) {
        workspace?.let { conversations.bind(it.id) }
    }

    // A screen that lives by the plan: one over three minutes old is asked for again.
    LaunchedEffect(Unit) { appState.refreshPlanIfStale() }

    // The installed channel inboxes the plan lets this workspace work in (the
    // web's channelInboxVisible) — an owner/admin surface, as in the console's
    // sidebar. One that goes away must not stay selected.
    val visibleChannels = remember(channels, plan, access) {
        if (!access.isAdmin) emptyList()
        else channels.filter { Entitlements.channelInboxVisible(plan.value, it.key) }
    }
    LaunchedEffect(visibleChannels, channel) {
        if (channel != null && visibleChannels.none { it.key == channel }) conversations.selectChannel(null)
    }

    // The queues: the AI queue is the web's aiQueueVisible, which also depends
    // on the AI switches and on whether it already holds threads.
    val allFilters = conversations.filters(plan.value, access, counts.automated)
    val chipFilters = conversations.chips(plan.value, access, counts.automated)
    // A queue that has just gone away must not stay selected with nothing behind it.
    LaunchedEffect(allFilters, filter) {
        if (filter !in allFilters) conversations.select(InboxFilter.OPEN)
    }
    // Nor the colleagues, on a plan that has taken the team chat away — once
    // the plan has said so, not while it is still being read.
    val teamChat = plan.value?.featureEnabled("inbox_team_chat") == true
    LaunchedEffect(teamChat, colleaguesShown, plan.isResolved) {
        if (colleaguesShown && plan.isResolved && !teamChat) conversations.select(filter)
    }

    // Loaded here and offered here, and nowhere else in the app: the inbox is
    // the one screen an operator is not in the middle of something on. Not
    // while it is only the list beside an open conversation, as on a tablet.
    val promoted by promotions.promotions.collectAsStateWithLifecycle()
    val dismissed by promotions.bannerDismissed.collectAsStateWithLifecycle()
    // Both flows are collected even though only one is read below: the answer
    // depends on both, and a value read out of a flow nobody is collecting
    // never recomposes when it changes — the banner would refuse to go away.
    val banner = remember(promoted, dismissed, plan) { promotions.banner(plan.value) }
    LaunchedEffect(workspace?.id, language) {
        promotions.load(workspace?.id, language)
    }
    LaunchedEffect(promoted, plan, inFront) {
        if (inFront) promotions.offerFullScreen(plan.value)
    }

    InboxScreen(
        state = inbox,
        language = language,
        onOpen = { onOpenConversation(it.id) },
        modifier = Modifier.statusBarsPadding(),
        myId = (session as? Session.SignedIn)?.user?.id,
        contentPadding = PaddingValues(bottom = bottomInset),
        filter = filter,
        allFilters = allFilters,
        chipFilters = chipFilters,
        counts = counts,
        channels = visibleChannels,
        selectedChannel = channel,
        intel = intel,
        refreshing = refreshing,
        search = search,
        onSelectFilter = conversations::select,
        onSelectChannel = conversations::selectChannel,
        onRefresh = {
            // Also whatever the launch failed to load: with no workspace
            // there is no list to refresh, and pulling is what people try.
            appState.retryIfIncomplete()
            conversations.refresh()
        },
        // Gated on the plan: a row that leads to a screen the server will
        // refuse is worse than no row.
        //
        // The keys are the registry's own, checked against
        // `server/services/billing/capabilityRegistry.ts`: `team_chat` and
        // `email` look like keys and are not. Only a key that is exactly
        // true opens a row, so a plan whose `email_inbox` is false shows no
        // mailbox.
        onOpenColleagues = conversations::showColleagues.takeIf { teamChat },
        colleaguesShown = colleaguesShown && teamChat,
        colleagues = { listModifier ->
            ColleaguesScreen(
                state = colleagueState,
                language = language,
                onOpen = {
                    // Before navigating, so the badge is gone by the time the
                    // thread is on screen rather than one refresh later.
                    colleagues.markRead(it.userId)
                    onOpenTeamThread(it.userId)
                },
                modifier = listModifier,
                contentPadding = PaddingValues(bottom = bottomInset),
                refreshing = colleaguesRefreshing,
                onRefresh = colleagues::refresh,
                onRetry = colleagues::retry,
                // Under the inbox's own field, which the list does not draw again.
                searching = search.text.isNotBlank(),
            )
        },
        // The mailbox is also an owner/admin section, as in the console's sidebar.
        onOpenEmail = onOpenEmail
            .takeIf { access.isAdmin && plan.value?.moduleEnabled("email_inbox") == true },
        mailboxes = mailboxes,
        emailUnread = emailUnread,
        colleaguesUnread = teamUnread?.messages,
        openUnread = openUnread,
        colleagueThreadsUnread = teamUnread?.threads ?: 0,
        banner = banner?.let { creative ->
            {
                PromoBanner(
                    creative = creative,
                    language = language,
                    onDismiss = promotions::dismissBanner,
                )
            }
        },
        syncNotice = syncProblem,
    )
}

@Composable
fun ChatRoute(
    conversationId: String,
    appState: AppState,
    api: ServerApi,
    conversations: InboxViewModel,
    language: Language,
    onBack: () -> Unit,
    onStartCall: (CallChannel) -> Unit,
    onOpenVisitor: (VisitorKey) -> Unit = {},
) {
    val graph = LocalAppGraph.current
    val currentLanguage = liveLanguage(language)
    val chatModel: ChatViewModel =
        viewModel(factory = viewModelFactory {
            val sync = graph?.syncGraph()
            if (sync != null) ChatViewModel(api, sync, outlive = graph.appScope, unsent = graph.unsent, language = currentLanguage)
            else ChatViewModel(api, language = currentLanguage)
        })
    // Read only while it is in front: under another screen, in a tab left
    // behind or with the app away, nothing is marked seen and notifications
    // for it are shown again.
    LifecycleStartEffect(chatModel) {
        chatModel.setVisible(true)
        onStopOrDispose { chatModel.setVisible(false) }
    }
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val session by appState.session.collectAsStateWithLifecycle()
    val plan by appState.entitlements.collectAsStateWithLifecycle()
    val inbox by conversations.state.collectAsStateWithLifecycle()
    val chat by chatModel.chat.collectAsStateWithLifecycle()
    val cachedConversation by chatModel.conversation.collectAsStateWithLifecycle()
    val draft by chatModel.draft.collectAsStateWithLifecycle()
    val sending by chatModel.sending.collectAsStateWithLifecycle()
    val unsentFile by chatModel.unsentFile.collectAsStateWithLifecycle()
    val canLoadEarlier by chatModel.canLoadEarlier.collectAsStateWithLifecycle()
    val loadingEarlier by chatModel.loadingEarlier.collectAsStateWithLifecycle()
    val earlierFailed by chatModel.earlierFailed.collectAsStateWithLifecycle()
    val shortcuts by chatModel.shortcuts.collectAsStateWithLifecycle()
    val notes by chatModel.notes.collectAsStateWithLifecycle()
    val members by chatModel.members.collectAsStateWithLifecycle()
    val voice by chatModel.sayNowVoice.collectAsStateWithLifecycle()
    val notice by chatModel.notice.collectAsStateWithLifecycle()
    // What the inbox knows about this visitor's device and country: the
    // face in the chat is the one on the row that was tapped.
    val intel by conversations.intel.collectAsStateWithLifecycle()

    // The route carries an id, not an object — which is right, because a route
    // has to survive process death and an object does not. The conversation
    // comes from the cache, by id: the inbox does not have to have loaded, or
    // even to list it, which is what lets a notification open a thread.
    val listed = (inbox as? InboxState.Loaded)?.conversations?.firstOrNull { it.id == conversationId }
    val conversation = cachedConversation ?: listed

    // A chat belongs to the workspace it was opened in. If the operator
    // switches workspace while it is on the stack it is not re-read under a
    // workspace it is not part of — and not popped from here either: the
    // shell takes every tab back to its root on a switch, and a pop from
    // here would take whatever is on top, which need not be this chat.
    var openedIn by rememberSaveable(conversationId) { mutableStateOf<String?>(null) }
    LaunchedEffect(conversationId, workspace?.id) {
        val ws = workspace?.id ?: return@LaunchedEffect
        val bound = openedIn
        if (bound != null && bound != ws) return@LaunchedEffect
        openedIn = ws
        chatModel.open(conversationId, ws, listed)
    }
    // Resolved or closed from here: back to the list it came from.
    val ended by chatModel.ended.collectAsStateWithLifecycle()
    LaunchedEffect(ended) {
        if (ended) {
            chatModel.endShown()
            onBack()
        }
    }
    // Opening a conversation answers its notification.
    val context = LocalContext.current
    LaunchedEffect(conversationId) {
        com.platform.app.core.push.Notifications.cancelConversation(context, conversationId)
    }
    val attachmentSource = remember(graph, workspace?.id, session) {
        val user = (session as? Session.SignedIn)?.user
        val ws = workspace?.id
        if (graph != null && user != null && ws != null) graph.attachmentSource(CacheScope(user.id, ws)) else null
    }

    val capabilities = remember(conversation) { ComposerCapabilities.resolve(conversation) }
    val aiManaged = capabilities.isAiManaged
    // No calls from the AI's inbox: the AI answers there, and a voice or
    // video call is a person on the line. An operator who wants to call takes
    // the thread over first, which puts it back in their own inbox — and the
    // calls come back with it.
    val callChannels = remember(plan, aiManaged) {
        if (aiManaged) CallChannels.NONE else CallChannels.resolve(plan.value)
    }

    var sheet by remember { mutableStateOf<ChatSheet?>(null) }
    var showShortcuts by remember { mutableStateOf(false) }
    var confirmSpam by remember { mutableStateOf(false) }
    var confirmBlock by rememberSaveable { mutableStateOf(false) }
    var reporting by rememberSaveable { mutableStateOf(false) }

    // Reading the bytes stays here rather than in the view model: a Uri is a
    // permission grant to one Activity, and a model that outlives the screen
    // would be holding a handle it is no longer allowed to open. Off the main
    // thread: a 10 MB file from a cloud provider would freeze the chat while
    // it comes.
    val routeScope = rememberCoroutineScope()
    var askingAiConsent by remember { mutableStateOf(false) }
    val send: (android.net.Uri) -> Unit = { uri ->
        routeScope.launch {
            when (val picked = readPickedFileOffMain(context, uri)) {
                is PickedFile.Ready -> chatModel.sendAttachment(
                    bytes = picked.bytes, fileName = picked.fileName, mimeType = picked.mimeType,
                )
                else -> picked.problemText(language)?.let(chatModel::report)
            }
        }
    }
    val photoPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri -> uri?.let(send) }
    val filePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri -> uri?.let(send) }

    val voiceNotes = rememberVoiceNotes(language, report = chatModel::report, send = chatModel::sendAttachment)

    ChatScreen(
        state = chat,
        language = language,
        onSend = {
            if (!aiManaged) {
                chatModel.send()
            } else {
                routeScope.launch { if (appState.hasAgreedToAi()) chatModel.sayNow() else askingAiConsent = true }
            }
        },
        modifier = Modifier.statusBarsPadding(),
        onBack = onBack,
        conversation = conversation,
        draft = draft,
        onDraftChange = chatModel::setDraft,
        sending = sending,
        capabilities = capabilities,
        // NOT plan-gated, because there is no such entitlement: the registry
        // has no `canned_responses` key, and failing closed on a key that
        // cannot exist would hide the button on every plan there is. Whether a
        // deployment carries the table is a separate question, and the
        // server answers it with a 501 that `ChatViewModel` already turns
        // into a "not set up on this server" empty state.
        canUseShortcuts = true,
        // The AI's own voice, offered only where the plan carries the AI.
        // Choosing between "as the specialist" and "as the assistant" on a
        // workspace with no AI module is a choice with one real option.
        sayNowVoice = voice.takeIf { aiManaged && plan.value?.moduleEnabled("ai_assistant") == true },
        onSayNowVoiceChange = chatModel::setSayNowVoice,
        draftMayGo = chatModel::draftMayGo,
        onAttachPhoto = {
            // Images only. `ImageAndVideo` would offer a kind the server's
            // allowlist does not carry (`GLOBAL_ALLOWED_MIMES`), so every
            // video the operator picked would be a wait followed by a 415.
            val opened = photoPicker.launchPicker(
                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
            )
            if (!opened) chatModel.report(Str.attachmentFailed(language))
        },
        onAttachFile = {
            if (!filePicker.launchPicker(AttachmentRules.PICKABLE_MIME_TYPES)) {
                chatModel.report(Str.attachmentFailed(language))
            }
        },
        onOpenShortcuts = {
            showShortcuts = true
            chatModel.loadShortcuts()
        },
        onStartRecording = voiceNotes.start,
        recordingSeconds = voiceNotes.recordingSeconds,
        onDiscardRecording = voiceNotes.discardRecording,
        onFinishRecording = voiceNotes.finish,
        recorded = voiceNotes.recorded,
        onSendRecorded = voiceNotes.sendRecorded,
        onDiscardRecorded = voiceNotes.discardRecorded,
        unsentFile = unsentFile,
        onRetryFile = chatModel::retryFile,
        onDiscardFile = chatModel::discardFile,
        loadAttachment = { id -> runCatching { api.attachmentData(id) }.getOrNull() },
        attachments = attachmentSource,
        onRetry = chatModel::retry,
        onDiscard = chatModel::discard,
        canLoadEarlier = canLoadEarlier,
        loadingEarlier = loadingEarlier,
        onLoadEarlier = chatModel::loadEarlier,
        earlierFailed = earlierFailed,
        onTopMoved = chatModel::topMoved,
        visitor = intel[conversationId],
        onOpenVisitor = conversation?.let { c ->
            {
                onOpenVisitor(
                    VisitorKey(
                        conversationId = c.id,
                        contactId = c.contactId,
                        name = c.contact?.name,
                        email = c.contact?.email,
                        avatarUrl = c.contact?.avatarUrl,
                        visitorCode = c.contact?.visitorCode,
                    )
                )
            }
        },
        header = {
            ConversationMenu(
                language = language,
                conversation = conversation,
                callChannels = callChannels,
                onOpenSheet = { wanted ->
                    if (wanted == ChatSheet.TRANSFER) chatModel.loadMembers()
                    sheet = wanted
                },
                onTakeOver = chatModel::takeOver,
                onVoiceCall = { onStartCall(CallChannel.AUDIO) },
                onVideoCall = { onStartCall(CallChannel.VIDEO) },
                onMarkSpam = { confirmSpam = true },
                onNotSpam = { chatModel.setSpam(false) },
                onBlock = { confirmBlock = true },
                onUnblock = { chatModel.setBlocked(false) },
                onReport = { reporting = true },
            )
        },
    )

    if (askingAiConsent) {
        AiConsentDialog(
            language = language,
            onAllow = {
                askingAiConsent = false
                appState.agreeToAi()
                chatModel.sayNow()
            },
            onDismiss = { askingAiConsent = false },
        )
    }

    if (confirmBlock) {
        BlockVisitorDialog(
            language = language,
            onBlock = { withIp -> confirmBlock = false; chatModel.setBlocked(true, withIp) },
            onDismiss = { confirmBlock = false },
        )
    }
    if (reporting) {
        ReportVisitorDialog(
            language = language,
            onReport = { reason, note -> reporting = false; chatModel.report(reason, note) },
            onDismiss = { reporting = false },
        )
    }

    // Asked first: marking moves the contact's other conversations too.
    if (confirmSpam) {
        AlertDialog(
            onDismissRequest = { confirmSpam = false },
            title = { Text(Str.markSpamQuestion(language)) },
            text = { Text(Str.markSpamExplained(language)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmSpam = false
                    chatModel.setSpam(true)
                }) { Text(Str.markSpam(language), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmSpam = false }) { Text(Str.cancel(language)) }
            },
        )
    }

    when (sheet) {
        ChatSheet.STATUS -> StatusSheet(
            language, conversation?.status, chatModel::setStatus,
        ) { sheet = null }

        ChatSheet.PRIORITY -> PrioritySheet(
            language, conversation?.priority, chatModel::setPriority,
        ) { sheet = null }

        ChatSheet.TRANSFER -> TransferSheet(
            language, members, (session as? Session.SignedIn)?.user?.id,
            conversation?.assignedTo, chatModel::assign,
        ) { sheet = null }

        ChatSheet.TAGS -> TagsSheet(
            language, conversation?.tags.orEmpty(), chatModel::setTags,
        ) { sheet = null }

        ChatSheet.NOTES -> NotesSheet(
            language, notes, chatModel::addNote, chatModel::deleteNote,
        ) { sheet = null }

        null -> Unit
    }

    if (showShortcuts) {
        CannedResponsePicker(
            language = language,
            state = shortcuts,
            onQueryChange = chatModel::loadShortcuts,
            onPick = { reply ->
                chatModel.insertShortcut(
                    reply,
                    CannedText.Context(
                        contactName = conversation?.contact?.name,
                        contactEmail = conversation?.contact?.email,
                        workspaceName = workspace?.name,
                        agentName = (appState.session.value as? Session.SignedIn)?.user?.fullName,
                        agentEmail = (appState.session.value as? Session.SignedIn)?.user?.email,
                    ),
                )
                showShortcuts = false
            },
            onDismiss = { showShortcuts = false },
        )
    }

    notice?.let { message ->
        LaunchedEffect(message) {
            // Shown once. A notice that stays on screen after the operator has
            // seen it becomes part of the furniture, and the next one does not
            // register as new.
            kotlinx.coroutines.delay(3_500)
            chatModel.dismissNotice()
        }
        // The NavHost's slot stacks its children, so this floats over the
        // transcript — but it has to be told to sit at the bottom, or it
        // lands over the conversation's own title.
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            Snackbar(Modifier.padding(Space.lg)) { Text(message) }
        }
    }
}

/** The Contacts tab: the workspace's address book, searchable, with each contact's visitor intel. */
@Composable
fun ContactsRoute(
    appState: AppState,
    contacts: ContactsViewModel,
    language: Language,
    onOpenContact: (String) -> Unit,
    bottomInset: Dp,
) {
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val state by contacts.state.collectAsStateWithLifecycle()
    val intel by contacts.intel.collectAsStateWithLifecycle()
    val refreshing by contacts.refreshing.collectAsStateWithLifecycle()

    val search = rememberSearchState(resetOn = workspace?.id ?: "-")
    LaunchedEffect(search) {
        snapshotFlow { search.text }.collect(contacts::setQuery)
    }

    LaunchedEffect(workspace?.id) {
        workspace?.let { contacts.bind(it.id) }
    }

    ContactsScreen(
        state = state,
        language = language,
        onOpen = { onOpenContact(it.id) },
        modifier = Modifier.statusBarsPadding(),
        contentPadding = PaddingValues(bottom = bottomInset),
        intel = intel,
        refreshing = refreshing,
        search = search,
        onRefresh = contacts::refresh,
        onRetry = contacts::retry,
    )
}

/**
 * The visitor of a chat, as a contact. The address book's row when it has
 * one — it carries the phone and the first-seen date — and otherwise what the
 * chat already knew; the device and the place from whichever list knows them.
 */
@Composable
fun VisitorContactRoute(
    key: VisitorKey,
    contacts: ContactsViewModel,
    conversations: InboxViewModel,
    language: Language,
    onBack: () -> Unit,
) {
    val conversationIntel by conversations.intel.collectAsStateWithLifecycle()
    val contactIntel by contacts.intel.collectAsStateWithLifecycle()
    val contact = remember(key) {
        key.contactId?.let(contacts::contact) ?: Contact(
            id = key.contactId ?: key.conversationId,
            name = key.name,
            email = key.email,
            avatarUrl = key.avatarUrl,
            visitorCode = key.visitorCode,
        )
    }
    Scaffold(
        topBar = {
            BackBar(
                title = if (contact.locked) {
                    Str.contactLocked(language)
                } else {
                    Format.contactName(
                        name = contact.name,
                        email = contact.email,
                        visitorCode = contact.visitorCode,
                        language = language,
                    )
                },
                language = language,
                onBack = onBack,
            )
        },
    ) { padding ->
        ContactDetailScreen(
            contact = contact,
            language = language,
            modifier = Modifier.padding(padding),
            profile = conversationIntel[key.conversationId] ?: key.contactId?.let { contactIntel[it] },
        )
    }
}

@Composable
fun ContactDetailRoute(
    contactId: String,
    appState: AppState,
    contacts: ContactsViewModel,
    language: Language,
    onBack: () -> Unit,
) {
    // Taken from the list the view model already holds rather than re-fetched.
    // The address book has no by-id endpoint, so a refetch would mean pulling
    // the whole book again to find one row of it.
    //
    // Read again as that list lands, and the list asked for here as well:
    // a detail restored after the process was away is on screen before
    // anything has loaded the book — on a phone the list is not composed
    // under it — and a row read only once, then, would stay empty for good.
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    LaunchedEffect(workspace?.id) {
        workspace?.let { contacts.bind(it.id) }
    }
    val book by contacts.state.collectAsStateWithLifecycle()
    val contact = remember(contactId, book) { contacts.contact(contactId) }
    val intel by contacts.intel.collectAsStateWithLifecycle()

    Scaffold(
        topBar = {
            BackBar(
                title = when {
                    contact == null -> Str.tabContacts(language)
                    contact.locked -> Str.contactLocked(language)
                    else -> Format.contactName(
                        name = contact.name,
                        email = contact.email,
                        visitorCode = contact.visitorCode,
                        language = language,
                    )
                },
                language = language,
                onBack = onBack,
            )
        },
    ) { padding ->
        ContactDetailScreen(
            contact = contact,
            language = language,
            modifier = Modifier.padding(padding),
            profile = intel[contactId],
        )
    }
}

/**
 * Team-chat activity from this operator's own realtime channel, or null in
 * previews and tests, which have no app graph — the screens then keep to
 * their poll.
 */
@Composable
internal fun rememberTeamSignals(): Flow<TeamSignal>? {
    val graph = LocalAppGraph.current
    return remember(graph) { graph?.syncGraph()?.coordinator?.team }
}

@Composable
fun TeamThreadRoute(
    peerId: String,
    appState: AppState,
    api: ServerApi,
    colleagues: ColleaguesViewModel,
    language: Language,
    onBack: () -> Unit,
    /** A voice or video call with this colleague, placed: the call screen opens on it. */
    onCall: (TeamCallKey) -> Unit,
    /**
     * Whether a call is on — any call screen on the stack, a visitor's or a
     * colleague's: a call's line in the thread then calls nobody back. Read
     * in composition as well as at the tap, so it reads snapshot state
     * ([Navigator.holdsCall] does: the stacks are snapshot lists).
     */
    callOn: () -> Boolean = { false },
) {
    val graph = LocalAppGraph.current
    val currentLanguage = liveLanguage(language)
    val thread: TeamThreadViewModel =
        viewModel(factory = viewModelFactory {
            if (graph != null) TeamThreadViewModel(api, outlive = graph.appScope, unsent = graph.unsent, language = currentLanguage)
            else TeamThreadViewModel(api, language = currentLanguage)
        })
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val state by thread.state.collectAsStateWithLifecycle()
    val me by thread.me.collectAsStateWithLifecycle()
    val draft by thread.draft.collectAsStateWithLifecycle()
    val sending by thread.sending.collectAsStateWithLifecycle()
    val unsentFile by thread.unsentFile.collectAsStateWithLifecycle()
    val sendFailed by thread.sendFailed.collectAsStateWithLifecycle()
    val notice by thread.notice.collectAsStateWithLifecycle()

    // Read again as the list lands: a thread opened from a notification at
    // a cold start is on screen before the colleagues have been read.
    val colleaguesState by colleagues.state.collectAsStateWithLifecycle()
    val colleague = remember(peerId, colleaguesState) { colleagues.colleague(peerId) }
    val context = LocalContext.current
    val session by appState.session.collectAsStateWithLifecycle()
    val attachmentSource = remember(graph, workspace?.id, session) {
        val user = (session as? Session.SignedIn)?.user
        val ws = workspace?.id
        if (graph != null && user != null && ws != null) graph.attachmentSource(CacheScope(user.id, ws)) else null
    }

    LaunchedEffect(workspace?.id, peerId) {
        workspace?.let {
            thread.open(it.id, peerId)
            // Idempotent: the list itself binds the same way.
            colleagues.bind(it.id)
        }
    }

    // Polls only while this screen is resumed. `repeatOnLifecycle` and not a
    // bare LaunchedEffect: the latter survives the app going to the
    // background, and a thread being re-read every ten seconds from a phone in
    // a pocket is somebody's battery and somebody's data.
    val lifecycleOwner = LocalLifecycleOwner.current
    val teamSignals = rememberTeamSignals()
    LaunchedEffect(lifecycleOwner, peerId, teamSignals) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            thread.pollWhileVisible(teamSignals)
        }
    }

    // On screen, this colleague's next message needs no notification — it is
    // arriving here — and the one already in the tray has done its job.
    val coordinator = remember(graph) { graph?.syncGraph()?.coordinator }
    LaunchedEffect(lifecycleOwner, peerId, coordinator) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            com.platform.app.core.push.Notifications.cancelTeamThread(context, peerId)
            coordinator?.openTeamThread(peerId)
            try {
                awaitCancellation()
            } finally {
                coordinator?.closeTeamThread(peerId)
            }
        }
    }

    val pickScope = rememberCoroutineScope()
    val sendPicked: (android.net.Uri) -> Unit = { uri ->
        pickScope.launch {
            when (val picked = readPickedFileOffMain(context, uri)) {
                is PickedFile.Ready ->
                    thread.sendAttachment(picked.bytes, picked.fileName, picked.mimeType)
                else -> picked.problemText(language)?.let(thread::report)
            }
        }
    }
    val photoPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri -> uri?.let(sendPicked) }
    val filePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri -> uri?.let(sendPicked) }
    val voiceNotes = rememberVoiceNotes(language, report = thread::report, send = thread::sendAttachment)

    val myAvatar by appState.avatarUrl.collectAsStateWithLifecycle()

    // A voice call and a video call with this colleague — here and nowhere
    // else in the app — each only when the plan has that kind
    // (`allowsTeamCall`, the iOS app's rule), following the plan as it
    // refreshes. The platform's and the workspace's own voice and video
    // switches are the server's to apply when the call is placed.
    val plan by appState.entitlements.collectAsStateWithLifecycle()
    val callChannels = listOf(CallChannel.AUDIO, CallChannel.VIDEO).filter { plan.value?.allowsTeamCall(it) == true }
    val place: (CallChannel) -> Unit = { channel ->
        val ws = workspace?.id
        if (ws != null) {
            onCall(
                TeamCallKey(
                    workspaceId = ws,
                    peerId = peerId,
                    // The profile name only: never the address a nameless
                    // colleague's thread is titled with, which the call's
                    // notification would show on the lock screen.
                    peerName = colleague?.fullName?.trim().orEmpty(),
                    peerAvatarUrl = colleague?.avatarUrl,
                    channel = channel.wire,
                ),
            )
        }
    }
    // A colleague calling back rings this phone through a notification, and
    // without notifications there is no ring: Android 13 and later deliver
    // none the app has not been allowed, a person on any version can switch
    // them off, and a phone that does not allow them is not even registered
    // for pushes (`PushRegistrar`). Placing a call needs no notification, so
    // the call still goes ahead — the explanation, with the way to the
    // setting, comes first, once per visit to the thread.
    var notificationsExplainedFor by remember { mutableStateOf<CallChannel?>(null) }
    var notificationsExplained by rememberSaveable { mutableStateOf(false) }
    val call: (CallChannel) -> Unit = { channel ->
        if (!notificationsExplained && !com.platform.app.core.push.Notifications.canPost(context)) {
            notificationsExplainedFor = channel
        } else {
            place(channel)
        }
    }
    notificationsExplainedFor?.let { channel ->
        AlertDialog(
            onDismissRequest = { notificationsExplainedFor = null },
            text = { Text(Str.teamCallNeedsNotifications(language)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        notificationsExplainedFor = null
                        notificationsExplained = true
                        place(channel)
                    },
                ) {
                    Text(if (channel == CallChannel.VIDEO) Str.teamCallVideoAction(language) else Str.teamCallVoiceAction(language))
                }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        notificationsExplainedFor = null
                        notificationsExplained = true
                        openAppNotificationSettings(context)
                    },
                ) { Text(Str.pushOpenSettings(language)) }
            },
        )
    }

    Scaffold(
        topBar = {
            // The colleague's face beside their name, as the visitor chat's
            // bar carries the visitor's.
            DetailTopBar(
                title = colleague?.displayName ?: Str.colleagues(language),
                backLabel = StrAndroid.back(language),
                onBack = onBack,
                leading = colleague?.let { peer ->
                    { OperatorAvatar(imageUrl = peer.avatarUrl, size = 40.dp) }
                },
                actions = {
                    callChannels.forEach { channel ->
                        val video = channel == CallChannel.VIDEO
                        IconButton(
                            onClick = { call(channel) },
                            modifier = Modifier.testTag(if (video) A11y.TEAM_CALL_VIDEO else A11y.TEAM_CALL_VOICE),
                        ) {
                            Icon(
                                if (video) Glyph.Videocam else Glyph.Call,
                                contentDescription = if (video) Str.teamCallVideoAction(language) else Str.teamCallVoiceAction(language),
                            )
                        }
                    }
                },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding)) {
            TeamThreadScreen(
                state = state,
                me = me,
                language = language,
                loadAttachment = thread::attachment,
                onRetry = thread::retry,
                attachments = attachmentSource,
                peerAvatarUrl = colleague?.avatarUrl,
                myAvatarUrl = myAvatar,
                // A call's line calls back as the bar's buttons call: the
                // same plan gate, the same notifications explanation — and
                // nothing while another call is on. Then the line is no
                // button at all, as on the iPhone, rather than a "Call back"
                // TalkBack announces and that does nothing (read here, in
                // composition, so it follows the stacks); the check at the
                // tap stays for a tap that races a call's screen opening.
                callBackChannels = if (callOn()) emptySet() else callChannels.toSet(),
                onCallBack = { channel -> if (channel in callChannels && !callOn()) call(channel) },
            ) {
                Composer(
                    language = language,
                    draft = draft,
                    onDraftChange = thread::setDraft,
                    capabilities = ComposerCapabilities.TEAM,
                    sending = sending,
                    onSend = thread::send,
                    onAttachPhoto = {
                        val opened = photoPicker.launchPicker(
                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                        )
                        if (!opened) thread.report(Str.attachmentFailed(language))
                    },
                    onAttachFile = {
                        if (!filePicker.launchPicker(AttachmentRules.PICKABLE_MIME_TYPES)) {
                            thread.report(Str.attachmentFailed(language))
                        }
                    },
                    // An internal thread has no saved replies and no AI voice:
                    // both are things you say to a customer.
                    onOpenShortcuts = {},
                    onStartRecording = voiceNotes.start,
                    recordingSeconds = voiceNotes.recordingSeconds,
                    onDiscardRecording = voiceNotes.discardRecording,
                    onFinishRecording = voiceNotes.finish,
                    recorded = voiceNotes.recorded,
                    onSendRecorded = voiceNotes.sendRecorded,
                    onDiscardRecorded = voiceNotes.discardRecorded,
                    unsentFile = unsentFile,
                    onRetryFile = thread::retryFile,
                    onDiscardFile = thread::discardFile,
                )
            }

            // One slot, two sources: the network's own sentence and
            // whatever the operator just tried that could not be done. The
            // specific one wins — it is the one they can act on.
            val problem = notice ?: Str.offlineBody(language).takeIf { sendFailed }
            if (problem != null) {
                Snackbar(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(Space.md),
                    action = {
                        TextButton(
                            onClick = {
                                thread.dismissNotice()
                                thread.dismissSendError()
                            },
                        ) { Text(Str.cancel(language)) }
                    },
                ) { Text(problem) }
            }
        }
    }
}

/**
 * A back arrow, a title, and a magnifier that brings the field down.
 *
 * The same bar the inbox wears, minus the queue menu — a pushed list still
 * needs a way back, which is the one thing the inbox's own bar never does.
 */
@Composable
private fun SearchableBar(
    title: String,
    language: Language,
    search: SearchState,
    onBack: () -> Unit,
    /** A second, quieter line — whose mailbox this is, when we know. */
    subtitle: String? = null,
    /** Before the title: the mailbox's ☰. */
    leading: (@Composable () -> Unit)? = null,
) {
    DetailTopBar(
        title = title,
        subtitle = subtitle,
        backLabel = StrAndroid.back(language),
        onBack = onBack,
        leading = leading,
    ) {
        IconButton(onClick = { search.toggle() }) {
            Icon(Icons.Filled.Search, contentDescription = Str.search(language))
        }
    }
}

@Composable
fun EmailInboxRoute(
    appState: AppState,
    email: EmailInboxViewModel,
    language: Language,
    onOpenThread: (String) -> Unit,
    onBack: () -> Unit,
    onCompose: () -> Unit = {},
) {
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val state by email.state.collectAsStateWithLifecycle()
    val mailbox by email.mailbox.collectAsStateWithLifecycle()
    val notConnected by email.notConnected.collectAsStateWithLifecycle()
    val refreshing by email.refreshing.collectAsStateWithLifecycle()
    val folder by email.folder.collectAsStateWithLifecycle()
    val loadingMore by email.loadingMore.collectAsStateWithLifecycle()
    val mailboxes by email.mailboxes.collectAsStateWithLifecycle()
    val provider by email.provider.collectAsStateWithLifecycle()
    val mailFolder by email.mailFolder.collectAsStateWithLifecycle()
    val folders by email.folders.collectAsStateWithLifecycle()
    val syncing by email.syncing.collectAsStateWithLifecycle()
    val drawer = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val shownFolder = folders.firstOrNull { it.id == mailFolder }
    val labelNames = remember(folders) {
        folders.filter { it.isLabel && it.name != null }.associate { it.id.removePrefix("label:") to it.name!! }
    }
    // Read again each time the menu opens: its counts are the ones to trust.
    LaunchedEffect(drawer.isOpen) {
        if (drawer.isOpen) email.refreshFolders()
    }
    BackHandler(enabled = drawer.isOpen) { scope.launch { drawer.close() } }

    val search = rememberSearchState(resetOn = workspace?.id ?: "-")
    LaunchedEffect(search) {
        snapshotFlow { search.text }.collect(email::setQuery)
    }
    LaunchedEffect(workspace?.id) {
        workspace?.let { email.bind(it.id) }
    }

    // The mailbox's folders behind its ☰, sliding in from the reading side.
    // Only a tap opens it: an edge swipe is the system's "back".
    ModalNavigationDrawer(
        drawerState = drawer,
        gesturesEnabled = drawer.isOpen,
        drawerContent = {
            EmailFolderDrawer(
                language = language,
                folders = folders,
                loading = folders.isEmpty(),
                selected = mailFolder,
                onSelect = { id ->
                    email.selectMailFolder(id)
                    scope.launch { drawer.close() }
                },
                mailboxes = mailboxes,
                selectedMailbox = provider,
                onSelectMailbox = { box ->
                    email.selectMailbox(box)
                    scope.launch { drawer.close() }
                },
            )
        },
    ) {
    Scaffold(
        topBar = {
            SearchableBar(
                // Two lines, the way a mail client names what it is showing:
                // which folder, and whose mailbox.
                title = StrEmail.folderName(language, mailFolder) ?: shownFolder?.name ?: Str.emailInbox(language),
                subtitle = mailbox,
                language = language,
                search = search,
                onBack = onBack,
                leading = if (notConnected) {
                    null
                } else {
                    {
                        IconButton(
                            onClick = { scope.launch { drawer.open() } },
                            modifier = Modifier.testTag(A11y.EMAIL_FOLDERS),
                        ) {
                            Icon(Glyph.Menu, contentDescription = StrEmail.folders(language))
                        }
                    }
                },
            )
        },
        floatingActionButton = {
            // A new mail, from wherever the list is — the button every mail
            // client keeps in this corner.
            if (!notConnected) {
                ExtendedFloatingActionButton(
                    onClick = onCompose,
                    icon = { Icon(Icons.Filled.Edit, contentDescription = null) },
                    text = { Text(StrEmail.compose(language)) },
                    modifier = Modifier.testTag(A11y.EMAIL_COMPOSE),
                )
            }
        },
    ) { padding ->
        EmailInboxScreen(
            state = state,
            language = language,
            // The thread's own screen unbolds the row, once it has read
            // from it whether the mail was unread.
            onOpen = { onOpenThread(it.id) },
            modifier = Modifier.padding(padding),
            mailbox = mailbox,
            notConnected = notConnected,
            refreshing = refreshing,
            search = search,
            onRefresh = email::refresh,
            onRetry = email::retry,
            folder = folder,
            onSelectFolder = email::selectFolder,
            hasMore = email.hasMore,
            loadingMore = loadingMore,
            onLoadMore = email::loadMore,
            onToggleStar = { email.toggleStar(it.id) },
            onToggleRead = { email.toggleRead(it.id) },
            mailboxes = mailboxes,
            selectedMailbox = provider,
            onSelectMailbox = email::selectMailbox,
            mailFolder = mailFolder,
            folderUnread = if (mailFolder == EmailMailFolder.INBOX) null else shownFolder?.unread,
            labelNames = labelNames,
            syncing = syncing,
        )
    }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EmailThreadRoute(
    threadId: String,
    appState: AppState,
    /** The mailbox the thread is in (`gmail`, `yahoo`); null for the one the list shows. */
    mailbox: String? = null,
    /** The folder it was opened from (`spam`, `drafts`, …); null is the inbox. */
    folder: String? = null,
    api: ServerApi,
    email: EmailInboxViewModel,
    language: Language,
    onBack: () -> Unit,
    onReply: ((EmailReplyMode) -> Unit)? = null,
) {
    val model: EmailThreadViewModel =
        viewModel(factory = liveLanguage(language).let { l -> viewModelFactory { EmailThreadViewModel(api, l) } })
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val state by model.state.collectAsStateWithLifecycle()
    val thread by model.thread.collectAsStateWithLifecycle()
    val draft by model.draft.collectAsStateWithLifecycle()
    val sending by model.sending.collectAsStateWithLifecycle()
    val sendFailed by model.sendFailed.collectAsStateWithLifecycle()
    val ownAddress by email.mailbox.collectAsStateWithLifecycle()
    var menuOpen by remember { mutableStateOf(false) }
    // Fixed when the screen opens: the list switching mailbox underneath
    // (on a tablet's other pane) does not move a thread out of its own.
    val provider = remember(threadId, mailbox) { mailbox ?: email.provider.value }

    LaunchedEffect(workspace?.id, threadId, provider, folder) {
        workspace?.let {
            // The mailbox's model bound here too, not only by its list: a
            // thread opened from a notification is on screen with the list
            // never composed beneath it (a phone shows one at a time), and
            // then nothing would ever learn the workspace's own address —
            // which is what keeps a Reply all from copying it back in.
            email.bind(it.id, provider)
            val known = email.openRow(threadId)
            model.open(
                workspaceId = it.id,
                threadId = threadId,
                known = known,
                mailbox = provider,
                // Unchanged since this device last read it: no request.
                cached = email.cachedThread(threadId, provider, known?.version, folder),
                remember = { response -> email.rememberThread(provider, response, folder) },
                folder = folder,
            )
        }
    }

    val context = LocalContext.current
    val graph = LocalAppGraph.current
    val coordinator = remember(graph) { graph?.syncGraph()?.coordinator }
    // On screen: its notification goes, a push about it stays quiet, and a
    // change made while it was behind another screen — a reply just sent
    // from the composer — is read now.
    LifecycleResumeEffect(threadId) {
        com.platform.app.core.push.Notifications.cancelEmailThread(context, threadId)
        coordinator?.openEmailThread(threadId)
        if (email.consumeStale(threadId)) model.reloadQuietly()
        onPauseOrDispose { coordinator?.closeEmailThread(threadId) }
    }
    // New mail in this thread while it is open: read it again, in place.
    LaunchedEffect(threadId) {
        email.threadChanges.collect { changed ->
            if (changed == null || threadId in changed) {
                email.consumeStale(threadId)
                model.reloadQuietly()
            }
        }
    }
    val session by appState.session.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var notice by remember { mutableStateOf<String?>(null) }
    /** A file of the mail is downloading to be opened; a second tap waits for it. */
    var downloading by remember { mutableStateOf(false) }
    // A mail's file, fetched into this account's own cache folder (cleared
    // at sign-out with the rest of it) and handed to whatever opens it.
    // The same file serves a picture drawn inside the mail (`cid:`).
    val fetchFile: suspend (EmailAttachmentView) -> java.io.File? = fetch@{ attachment ->
        val ws = workspace?.id ?: return@fetch null
        val user = (session as? Session.SignedIn)?.user ?: return@fetch null
        val media = graph?.media ?: return@fetch null
        val kept: suspend () -> java.io.File? = {
            media.mailFile(CacheScope(user.id, ws), attachment.id, attachment.filename) { part ->
                part.writeBytes(api.emailAttachmentData(ws, attachment.id, provider))
            }
        }
        // Asked once more on a null: the download this one waited on was
        // another's — a picture in the mail that ran out of time.
        runCatching { kept() ?: kept() }.getOrNull()
    }
    val loadInline: (EmailAttachmentView) -> Pair<String, ByteArray>? = inline@{ attachment ->
        // Asked on the WebView's own loading thread, never the main one.
        if ((attachment.sizeBytes ?: 0L) > INLINE_PICTURE_MAX_BYTES) return@inline null
        val file = runBlocking { withTimeoutOrNull(INLINE_PICTURE_WAIT_MS) { fetchFile(attachment) } } ?: return@inline null
        (attachment.contentType?.takeIf { it.startsWith("image/") } ?: "image/*") to file.readBytes()
    }
    val openAttachment: (EmailAttachmentView) -> Unit = open@{ attachment ->
        if (downloading) return@open
        downloading = true
        scope.launch {
            val file = try {
                fetchFile(attachment)
            } finally {
                downloading = false
            }
            file?.let { graph?.media?.lease(it, OPEN_LEASE_MS) }
            notice = when {
                file == null -> StrEmail.downloadFailed(language)
                !AttachmentFiles.openFile(context, file, attachment.contentType) -> StrEmail.openFailed(language)
                else -> null
            }
        }
    }

    Scaffold(
        topBar = {
            DetailTopBar(
                title = Str.emailInbox(language),
                backLabel = StrAndroid.back(language),
                onBack = onBack,
                actions = {
                    // The star where it is seen, in the bar, rather than in a
                    // menu: it is the one thing done to nearly every mail.
                    val starred = thread?.isStarred == true
                    IconButton(onClick = {
                        model.toggleStar()
                        email.setStarredLocally(threadId, !starred)
                    }) {
                        Icon(
                            if (starred) Icons.Filled.Star else Glyph.StarOutline,
                            contentDescription = if (starred) StrEmail.unstar(language) else StrEmail.star(language),
                            tint = if (starred) AppTheme.colors.warning else LocalContentColor.current,
                        )
                    }
                    Box {
                        IconButton(
                            onClick = { menuOpen = true },
                            modifier = Modifier.testTag(A11y.EMAIL_MENU),
                        ) {
                            Icon(
                                Icons.Filled.MoreVert,
                                contentDescription = StrAndroid.moreOptions(language),
                            )
                        }
                        DropdownMenu(
                            menuOpen,
                            onDismissRequest = { menuOpen = false },
                            shape = RoundedCornerShape(Radius.lg),
                        ) {
                            DropdownMenuItem(
                                text = { Text(Str.emailMarkUnread(language)) },
                                leadingIcon = {
                                    Icon(Icons.Filled.Email, contentDescription = null)
                                },
                                onClick = {
                                    menuOpen = false
                                    // Sent by the mailbox's model, which
                                    // outlives this screen: the thread's own
                                    // scope ends with the onBack() below and
                                    // would cancel the request on its way.
                                    email.setRead(threadId, read = false)
                                    // The copy kept on the device says read; it no longer is.
                                    email.noteChanged(threadId)
                                    // And back out, because the thread you
                                    // just marked unread is one you are done
                                    // with — staying on it would mark it read
                                    // again the moment anything reloaded.
                                    onBack()
                                },
                            )
                        }
                    }
                },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding)) {
            EmailThreadScreen(
                state = state,
                thread = thread,
                language = language,
                mailbox = ownAddress,
                onRetry = model::retry,
                onOpenAttachment = openAttachment,
                onReply = onReply,
                loadInline = loadInline,
            )

            // The file on its way: said at once, not only once it opens.
            if (downloading) {
                Surface(
                    shape = RoundedCornerShape(Radius.pill),
                    color = MaterialTheme.colorScheme.inverseSurface,
                    contentColor = MaterialTheme.colorScheme.inverseOnSurface,
                    modifier = Modifier.align(Alignment.BottomCenter).padding(Space.md).testTag(A11y.EMAIL_DOWNLOADING),
                ) {
                    Row(
                        Modifier.padding(horizontal = Space.lg, vertical = Space.sm),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Space.sm),
                    ) {
                        CircularProgressIndicator(
                            Modifier.size(18.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.inverseOnSurface,
                        )
                        Text(StrEmail.downloadingFile(language), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }

            notice?.let { text ->
                Snackbar(
                    modifier = Modifier.align(Alignment.BottomCenter).padding(Space.md),
                    action = { TextButton(onClick = { notice = null }) { Text(Str.cancel(language)) } },
                ) { Text(text) }
            }

            if (sendFailed) {
                Snackbar(
                    modifier = Modifier.align(Alignment.BottomCenter).padding(Space.md),
                    action = {
                        TextButton(onClick = model::dismissSendError) {
                            Text(Str.cancel(language))
                        }
                    },
                ) { Text(Str.emailSendFailed(language)) }
            }
        }
    }
}

/**
 * Writing a mail — new, or answering a thread — with Send in the bar and
 * the paperclip beside it. Leaving with words written asks first.
 */
@Composable
fun EmailComposeRoute(
    sourceThreadId: String?,
    /** The mailbox it is written from; null for the one the list shows. */
    mailbox: String? = null,
    /** The folder the thread was opened from (`spam`, `trash`, …); null is the inbox. */
    folder: String? = null,
    mode: EmailReplyMode?,
    appState: AppState,
    api: ServerApi,
    email: EmailInboxViewModel,
    language: Language,
    onClose: () -> Unit,
) {
    val model: EmailComposeViewModel =
        viewModel(factory = liveLanguage(language).let { l -> viewModelFactory { EmailComposeViewModel(api, l) } })
    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val ownAddress by email.mailbox.collectAsStateWithLifecycle()
    val form by model.form.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var confirmDiscard by remember { mutableStateOf(false) }

    LaunchedEffect(workspace?.id) {
        val ws = workspace ?: return@LaunchedEffect
        // A reply is prefilled once, and the workspace's own address is what
        // it leaves out of To and Cc. Read before the mailbox is known — a
        // thread opened from a notification, the mailbox's list never shown,
        // or Reply all tapped the moment the thread opens — Reply all would
        // put the workspace's own address back in Cc. So the model is bound
        // here too, and a reply waits a moment for the address; one that
        // never comes (a request that fails) is prefilled without it.
        val provider = mailbox ?: email.provider.value
        email.bind(ws.id, provider)
        val own = if (sourceThreadId != null && (mode == EmailReplyMode.REPLY || mode == EmailReplyMode.REPLY_ALL)) {
            withTimeoutOrNull(MAILBOX_WAIT_MS) { email.mailbox.first { it != null } }
        } else {
            null
        }
        model.start(ws.id, sourceThreadId, mode, own ?: email.mailbox.value, provider, folder)
    }
    LaunchedEffect(form.sent) {
        if (form.sent) {
            android.widget.Toast.makeText(context, StrEmail.sent(language), android.widget.Toast.LENGTH_SHORT).show()
            // The thread answered has a new message: read again when it is back on screen.
            if (mode != EmailReplyMode.FORWARD) email.noteChanged(sourceThreadId)
            email.refresh()
            onClose()
        }
    }

    val pickScope = rememberCoroutineScope()
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        pickScope.launch {
            when (val picked = readPickedFileOffMain(context, uri)) {
                is PickedFile.Ready -> model.attach(picked.bytes, picked.fileName, picked.mimeType)
                else -> picked.problemText(language)?.let(model::report)
            }
        }
    }
    val close = { if (form.touched && !form.sent) confirmDiscard = true else onClose() }
    BackHandler(enabled = form.touched && !form.sent) { confirmDiscard = true }

    Scaffold(
        topBar = {
            DetailTopBar(
                title = when (mode) {
                    EmailReplyMode.REPLY -> StrEmail.reply(language)
                    EmailReplyMode.REPLY_ALL -> StrEmail.replyAll(language)
                    EmailReplyMode.FORWARD -> StrEmail.forward(language)
                    null -> StrEmail.newMessage(language)
                },
                subtitle = ownAddress,
                backLabel = StrAndroid.back(language),
                onBack = close,
                actions = {
                    IconButton(
                        onClick = {
                            if (!filePicker.launchPicker(AttachmentRules.PICKABLE_MIME_TYPES)) {
                                model.report(Str.attachmentFailed(language))
                            }
                        },
                        enabled = !form.sending,
                    ) {
                        Icon(Glyph.Paperclip, contentDescription = StrEmail.addAttachment(language))
                    }
                    IconButton(
                        onClick = model::send,
                        enabled = !form.sending && form.ready,
                        modifier = Modifier.testTag(A11y.EMAIL_COMPOSE_SEND),
                    ) {
                        if (form.sending) {
                            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        } else {
                            Icon(
                                Icons.AutoMirrored.Filled.Send,
                                contentDescription = Str.emailSend(language),
                                tint = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding)) {
            EmailComposeScreen(
                form = form,
                language = language,
                onToChange = model::setTo,
                onCcChange = model::setCc,
                onBccChange = model::setBcc,
                onShowCopies = model::showCopies,
                onSubjectChange = model::setSubject,
                onBodyChange = model::setBody,
                onRemoveAttachment = model::removeAttachment,
            )
            form.error?.let { text ->
                Snackbar(
                    modifier = Modifier.align(Alignment.BottomCenter).padding(Space.md),
                    action = { TextButton(onClick = model::dismissError) { Text(Str.cancel(language)) } },
                ) { Text(text) }
            }
        }
    }

    if (confirmDiscard) {
        AlertDialog(
            onDismissRequest = { confirmDiscard = false },
            title = { Text(StrEmail.discardDraft(language)) },
            confirmButton = {
                TextButton(onClick = { confirmDiscard = false; onClose() }) {
                    Text(StrEmail.discard(language), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDiscard = false }) { Text(StrEmail.keepEditing(language)) }
            },
        )
    }
}

/**
 * A call, from the invitation going out.
 *
 * The invitation is created HERE rather than in the chat, so that a route
 * which survives process death can recreate the call rather than resume a
 * half-built one — and so the chat never holds a call's state.
 */
@Composable
fun CallRoute(
    key: CallKey,
    conversationId: String,
    channel: CallChannel,
    appState: AppState,
    api: ServerApi,
    conversations: InboxViewModel,
    language: Language,
    onDone: () -> Unit,
    /** Keeps the call going in a small bubble over the rest of the app. */
    onMinimise: () -> Unit = {},
) {
    val context = LocalContext.current
    val graph = LocalAppGraph.current
    val session: CallSession = viewModel(
        // The room is built INSIDE the factory, so it is created exactly once
        // with the session and turning the phone does not build a second one
        // beside the one that is actually connected. The foreground service
        // too: the call keeps its microphone with the app behind another.
        factory = viewModelFactory {
            val app = context.applicationContext
            CallSession(
                api = api,
                room = LiveKitRoom(app),
                foreground = ServiceCallForeground(app),
                hangUps = graph?.callHangUps ?: emptyFlow(),
            )
        },
    )
    val room = session.room as LiveKitRoom

    val phase by session.phase.collectAsStateWithLifecycle()
    val connectedAt by session.connectedAt.collectAsStateWithLifecycle()
    val muted by session.muted.collectAsStateWithLifecycle()
    val cameraOn by session.cameraOn.collectAsStateWithLifecycle()
    val speakerOn by session.speakerOn.collectAsStateWithLifecycle()
    val relayWarning by session.relayWarning.collectAsStateWithLifecycle()
    val degraded by session.degraded.collectAsStateWithLifecycle()
    val remoteVideo by room.remoteVideo.collectAsStateWithLifecycle()
    val localVideo by room.localVideo.collectAsStateWithLifecycle()

    val workspace by appState.selectedWorkspace.collectAsStateWithLifecycle()

    // Who we are calling: the cache's row for this conversation, else the
    // inbox's. A call that could not find its name is still a call.
    val inbox by conversations.state.collectAsStateWithLifecycle()
    val intel by conversations.intel.collectAsStateWithLifecycle()
    val signedIn by appState.session.collectAsStateWithLifecycle()
    val cachedFlow = remember(graph, workspace?.id, signedIn, conversationId) {
        val user = (signedIn as? Session.SignedIn)?.user
        val ws = workspace?.id
        if (graph != null && user != null && ws != null) {
            graph.sync.conversations.observeConversation(CacheScope(user.id, ws), conversationId)
        } else {
            kotlinx.coroutines.flow.flowOf(null)
        }
    }
    val cached by cachedFlow.collectAsStateWithLifecycle(initialValue = null)
    val conversation = cached ?: remember(inbox, conversationId) {
        (inbox as? InboxState.Loaded)?.conversations?.firstOrNull { it.id == conversationId }
    }

    // The permissions are asked for at the moment the call starts, not at
    // launch. A refusal is not fatal: the session degrades and says which
    // half of the call the operator is missing.
    val wanted = remember(channel) {
        if (channel == CallChannel.VIDEO) {
            arrayOf(android.Manifest.permission.RECORD_AUDIO, android.Manifest.permission.CAMERA)
        } else {
            arrayOf(android.Manifest.permission.RECORD_AUDIO)
        }
    }
    var permissionsAsked by remember { mutableStateOf(false) }
    val permissions = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { permissionsAsked = true }

    LaunchedEffect(wanted) {
        // Asked once, before the call: a screen brought back from its bubble
        // composes this again, and must not ask over a call in progress.
        if (session.started) {
            permissionsAsked = true
            return@LaunchedEffect
        }
        val missing = wanted.any {
            ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing) permissions.launch(wanted) else permissionsAsked = true
    }

    // Asks the session to call; it does not do the calling. The request
    // belongs to something that outlives a recomposition, and this effect is
    // not that: it is keyed on `permissionsAsked`, which its own body sets,
    // so its first run is always cancelled mid-flight. `start` is
    // idempotent, so however often this runs again, one call is one
    // invitation.
    LaunchedEffect(workspace?.id, permissionsAsked) {
        if (!permissionsAsked) return@LaunchedEffect
        val id = workspace?.id ?: return@LaunchedEffect
        session.start(
            workspaceId = id,
            conversationId = conversationId,
            channel = channel,
            language = language,
        )
    }

    // Read as the inbox resolves rather than frozen when the call started:
    // the list can still be loading at the moment an operator dials, and a
    // screen that captured the name then would say "visitor" for the whole
    // call about somebody the app knows perfectly well.
    val contactName = Format.contactName(
        name = conversation?.contact?.name,
        email = conversation?.contact?.email,
        visitorCode = conversation?.contact?.visitorCode,
        language = language,
    ).ifEmpty { Str.unknownVisitor(language) }
    // Its ongoing notification names the visitor as this screen does.
    val contactAvatarUrl = conversation?.contact?.avatarUrl
    LaunchedEffect(contactName, contactAvatarUrl) { session.describe(contactName, contactAvatarUrl) }

    val active = rememberCallSessionPresence(key, session, room, channel)
    val visitor = intel[conversationId]
    LaunchedEffect(active, contactName, contactAvatarUrl, visitor) {
        active?.identity?.value = com.platform.app.feature.call.ActiveCallIdentity(contactName, contactAvatarUrl, visitor)
    }
    CallBackHandlers(phase, onMinimise = onMinimise, onDone = onDone)

    CallScreen(
        phase = phase,
        channel = channel,
        contactName = contactName,
        language = language,
        contactAvatarUrl = contactAvatarUrl,
        visitor = intel[conversationId],
        connectedAt = connectedAt,
        muted = muted,
        cameraOn = cameraOn,
        speakerOn = speakerOn,
        relayWarning = relayWarning,
        degraded = degraded,
        remoteVideo = remoteVideo,
        localVideo = localVideo,
        room = room,
        onToggleMute = rememberMicToggle({ session.muted.value }, session::toggleMute),
        onToggleCamera = rememberCameraToggle({ session.cameraOn.value }, session::toggleCamera),
        onToggleSpeaker = session::toggleSpeaker,
        onHangUp = session::hangUp,
        onDone = onDone,
        onMinimise = onMinimise,
    )
}

/**
 * A call-centre call that rang this phone: the ring with Answer and Decline,
 * then — answered — the same call screen as any other call.
 *
 * Reached from the ring's own notification (tapped, or shown full screen
 * over the lock screen) or from its Answer button, in which case it answers
 * on arrival. Declining here, like declining on the notification, only
 * silences this phone; the call stays on offer to everybody else.
 */
@Composable
fun IncomingCallRoute(
    key: IncomingCallKey,
    api: ServerApi,
    language: Language,
    /** Whether the screen now in front is a call ringing, or answered, on this phone. */
    ringInFront: () -> Boolean,
    onDone: () -> Unit,
    /** Keeps the answered call going in a small bubble over the rest of the app. */
    onMinimise: () -> Unit = {},
) {
    val context = LocalContext.current
    val graph = LocalAppGraph.current
    val session: CallSession = viewModel(
        factory = viewModelFactory {
            val app = context.applicationContext
            CallSession(
                api = api,
                room = LiveKitRoom(app),
                foreground = ServiceCallForeground(app),
                hangUps = graph?.callHangUps ?: emptyFlow(),
            )
        },
    )
    val room = session.room as LiveKitRoom
    val channel = remember(key.channel) { CallChannel.from(key.channel) }

    val phase by session.phase.collectAsStateWithLifecycle()
    val connectedAt by session.connectedAt.collectAsStateWithLifecycle()
    val muted by session.muted.collectAsStateWithLifecycle()
    val cameraOn by session.cameraOn.collectAsStateWithLifecycle()
    val speakerOn by session.speakerOn.collectAsStateWithLifecycle()
    val relayWarning by session.relayWarning.collectAsStateWithLifecycle()
    val degraded by session.degraded.collectAsStateWithLifecycle()
    val remoteVideo by room.remoteVideo.collectAsStateWithLifecycle()
    val localVideo by room.localVideo.collectAsStateWithLifecycle()

    // First of this screen's effects, and it does not suspend, so an Answer
    // that came with the key (the effect below) finds a ringing call.
    LaunchedEffect(key.callId) {
        session.ring(workspaceId = key.workspaceId, callSessionId = key.callId, channel = channel, language = language)
        // The ring ran out, or is no longer up on this phone — stopped by a
        // cancel this screen was not there to hear (a cold start from the
        // full-screen ring), declined on the notification: the screen does
        // not go on offering a call that is gone. Not for an Answer that came
        // with the key, which already silenced the ring.
        if (!key.answer) {
            session.watchRing(
                expiresAtMillis = key.expiresAt * 1000,
                // The application's context: the session outlives this activity
                // across a rotation, and must not hold on to it.
                ringGone = { !com.platform.app.core.push.CallNotifications.isRinging(context.applicationContext, key.callId) },
            )
        }
    }

    // Its ongoing notification names the caller as this screen does, with
    // the silhouette: a ring carries no photo.
    val callerName = key.caller.ifBlank { Str.unknownVisitor(language) }
    LaunchedEffect(callerName) { session.describe(callerName, avatarUrl = null) }

    val active = rememberCallSessionPresence(key, session, room, channel)
    LaunchedEffect(active, callerName) {
        active?.identity?.value = com.platform.app.feature.call.ActiveCallIdentity(callerName)
    }
    CallBackHandlers(phase, onMinimise = onMinimise, onDone = onDone)

    val wanted = remember(channel) {
        if (channel == CallChannel.VIDEO) {
            arrayOf(android.Manifest.permission.RECORD_AUDIO, android.Manifest.permission.CAMERA)
        } else {
            arrayOf(android.Manifest.permission.RECORD_AUDIO)
        }
    }
    // A refusal is not fatal here either: the call is answered, and the
    // session says which half of it the operator is missing.
    val permissions = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { session.answer() }
    val silence = {
        com.platform.app.core.push.CallNotifications.stop(context, key.callId, missed = false, language = language)
        com.platform.app.core.push.CallNotifications.forget(key.callId)
    }
    // Only a ring is answered: the key's own Answer, run again as the screen
    // comes back from its bubble, asks for nothing twice.
    val answer = {
        if (session.phase.value == com.platform.app.feature.call.CallPhase.Ringing) {
            session.answerAsked()
            silence()
            val missing = wanted.any {
                ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED
            }
            if (missing) permissions.launch(wanted) else session.answer()
        }
    }
    LaunchedEffect(key.callId, key.answer) {
        if (key.answer) answer()
    }
    // Back on the ring is Decline, as on a colleague's ring: the ring stops
    // here, and — a plain handler — the predictive preview never slides the
    // ring away to show the screen behind it.
    BackHandler(enabled = phase == com.platform.app.feature.call.CallPhase.Ringing) {
        silence()
        session.decline()
        onDone()
    }
    // The server stopped the ring — somebody else took it, or the caller gave up.
    LaunchedEffect(graph, key.callId) {
        graph?.callCancels?.collect { cancel ->
            if (cancel.callId == key.callId) session.noLongerRinging()
        }
    }
    // Shown over the lock screen for the call, and only for the call — unless
    // the screen that took its place is a ring of its own (a colleague's,
    // opened over this one), which the tap that opened it has just put there.
    val inFront by rememberUpdatedState(ringInFront)
    DisposableEffect(Unit) {
        onDispose { if (!inFront()) (context as? com.platform.app.MainActivity)?.showOverLockScreen(false) }
    }

    CallScreen(
        phase = phase,
        channel = channel,
        contactName = callerName,
        language = language,
        connectedAt = connectedAt,
        muted = muted,
        cameraOn = cameraOn,
        speakerOn = speakerOn,
        relayWarning = relayWarning,
        degraded = degraded,
        remoteVideo = remoteVideo,
        localVideo = localVideo,
        room = room,
        onToggleMute = rememberMicToggle({ session.muted.value }, session::toggleMute),
        onToggleCamera = rememberCameraToggle({ session.cameraOn.value }, session::toggleCamera),
        onToggleSpeaker = session::toggleSpeaker,
        onHangUp = session::hangUp,
        onDone = onDone,
        onAnswer = answer,
        onDecline = {
            silence()
            session.decline()
            onDone()
        },
        onMinimise = onMinimise,
    )
}

/**
 * Back on a call's screen, which never shows the screen under it (a plain
 * Back handler, not the predictive one): on a call placed or answered it
 * minimises the call into its bubble; on a finished one it is Done. A ring
 * keeps its own (Decline).
 */
@Composable
internal fun CallBackHandlers(phase: com.platform.app.feature.call.CallPhase, onMinimise: () -> Unit, onDone: () -> Unit) {
    val stage = phase.activeStage()
    BackHandler(enabled = stage.minimisable, onBack = onMinimise)
    BackHandler(enabled = stage == com.platform.app.feature.call.ActiveCallStage.OVER, onBack = onDone)
}

/** A visitor's or a call-centre call, published for its picture-in-picture window and bubble. */
@Composable
private fun rememberCallSessionPresence(
    key: Screen,
    session: CallSession,
    room: com.platform.app.feature.call.LiveKitRoom,
    channel: CallChannel,
): com.platform.app.feature.call.ActiveCall? = rememberActiveCall(session) {
    com.platform.app.feature.call.ActiveCall(
        owner = session,
        screen = key,
        colleague = false,
        state = kotlinx.coroutines.flow.combine(session.phase, session.connectedAt, session.muted) { p, at, m ->
            com.platform.app.feature.call.ActiveCallState(
                stage = p.activeStage(),
                since = at,
                muted = m,
                video = channel == CallChannel.VIDEO,
            )
        }.stateIn(
            session.viewModelScope,
            kotlinx.coroutines.flow.SharingStarted.Eagerly,
            com.platform.app.feature.call.ActiveCallState(com.platform.app.feature.call.ActiveCallStage.OUTGOING),
        ),
        room = room,
        toggleMute = session::toggleMute,
        hangUp = session::hangUp,
        endAndTellServer = session::endAndTellServer,
        incoming = key is IncomingCallKey,
    )
}

@Composable
fun SettingsRoute(
    appState: AppState,
    api: ServerApi,
    language: Language,
    onOpenProfile: () -> Unit,
    onOpenSecurity: () -> Unit,
    onOpenNotifications: () -> Unit,
    bottomInset: Dp,
    onOpenSupportChat: () -> Unit = {},
    onOpenDeleteAccount: () -> Unit = {},
    onOpenBlockedVisitors: () -> Unit = {},
) {
    val privacyPolicyUrl by appState.privacyPolicyUrl.collectAsStateWithLifecycle()
    val settings: SettingsViewModel = viewModel(factory = viewModelFactory { SettingsViewModel(api) })

    // Online support: whether the platform's team is there, and what it
    // wrote that is unread — read while the page is shown and on its news.
    val supportModel: com.platform.app.feature.support.SupportStatusViewModel = viewModel(
        key = "settings-support",
        factory = viewModelFactory { com.platform.app.feature.support.SupportStatusViewModel(api) },
    )
    val supportStatus by supportModel.status.collectAsStateWithLifecycle()
    val supportSignals = rememberSupportSignals()
    val supportLifecycle = LocalLifecycleOwner.current
    LaunchedEffect(supportLifecycle, supportSignals) {
        supportLifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { supportModel.follow(supportSignals) }
    }
    // Asked again each time the page is shown. The model lives as long as the
    // session, so asking once would let a first request that failed leave
    // "offline" in place of the switches until the app is killed, and the
    // online/offline line would never move while the schedule turns it over.
    // Not while its own first ask is still on the way.
    LifecycleResumeEffect(settings) {
        if (settings.availability.value !is AvailabilityState.Loading) settings.load()
        // A failed save was said on this visit, and the next one reads the
        // switches again. Taken away on leaving, not on coming back: a save
        // that fails while the operator is elsewhere is still news then.
        onPauseOrDispose { settings.dismissSaveFailure() }
    }
    val appearance by appState.appearance.collectAsStateWithLifecycle()
    val workspaces by appState.workspaces.collectAsStateWithLifecycle()
    val selected by appState.selectedWorkspace.collectAsStateWithLifecycle()
    val plan by appState.entitlements.collectAsStateWithLifecycle()
    val availability by settings.availability.collectAsStateWithLifecycle()
    val saveFailed by settings.saveFailed.collectAsStateWithLifecycle()
    val session by appState.session.collectAsStateWithLifecycle()
    val user = (session as? Session.SignedIn)?.user
    val avatarUrl by appState.avatarUrl.collectAsStateWithLifecycle()
    val dynamicColor by appState.dynamicColor.collectAsStateWithLifecycle()
    // Super Admin → Mobile App → Android decides which sections are here.
    val config by appState.appConfig.collectAsStateWithLifecycle()
    val supportSummary = supportStatus?.let {
        com.platform.app.feature.settings.SupportSummary(status = it, showSupport = config.showSupport)
    }

    // Measured each time the screen is shown; a size is only interesting
    // when somebody is looking at it — and not at all while it is hidden.
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    var storage by remember { mutableStateOf<com.platform.app.StorageUsage?>(null) }
    LaunchedEffect(graph, config.showStorage) {
        if (config.showStorage) storage = graph?.storageUsage()
    }


    SettingsScreen(
        language = language,
        appearance = appearance,
        account = AccountHeader(
            name = user?.displayName.orEmpty(),
            email = user?.email,
            avatarUrl = avatarUrl,
        ),
        workspaces = workspaces,
        selectedWorkspace = selected,
        planName = plan.value?.plan?.name,
        availability = availability,
        availabilitySaveFailed = saveFailed,
        appVersion = BuildConfig.VERSION_NAME,
        onOpenProfile = onOpenProfile,
        onOpenSecurity = onOpenSecurity,
        onOpenNotifications = onOpenNotifications,
        onSelectWorkspace = appState::selectWorkspace,
        onSelectLanguage = appState::setLanguage,
        onSelectAppearance = appState::setAppearance,
        onSetForceOffline = settings::setForceOffline,
        onSetAvailableWhenUsingApp = settings::setAvailableWhenUsingApp,
        onSetScheduleEnabled = settings::setScheduleEnabled,
        onSignOut = appState::logOut,
        contentPadding = PaddingValues(bottom = bottomInset),
        // Wallpaper colours exist from Android 12; before that there is
        // nothing to offer and the row is left out.
        // Nor where Super Admin has kept everyone on the brand colours.
        dynamicColor = dynamicColor.takeIf {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && config.allowWallpaperColors
        },
        onSetDynamicColor = appState::setDynamicColor,
        showNotifications = config.showNotificationSettings,
        showSecurity = config.showSecurity,
        // A phone with no browser has nothing to open it with; the tap does nothing.
        support = supportSummary,
        onOpenSupportChat = onOpenSupportChat,
        onOpenDeleteAccount = onOpenDeleteAccount,
        // Of the workspace on screen; before there is one, there is no list.
        onOpenBlockedVisitors = onOpenBlockedVisitors.takeIf { selected != null },
        privacyPolicyUrl = privacyPolicyUrl.takeIf { com.platform.app.core.AppBrand.linksToWebsite },
        storage = storage,
        // Null leaves the whole Storage section out; the cache keeps working.
        onClearCache = graph?.takeIf { config.showStorage }?.let { g ->
            {
                storage = null
                // On the app's scope, not this screen's: a clear that is
                // half done because the operator tapped Back is worse than
                // one that finishes.
                // The application context, not the screen's: this can finish
                // after the screen is gone and must not hold its Activity.
                val appContext = context.applicationContext
                g.appScope.launch {
                    g.clearCache()
                    storage = g.storageUsage()
                    android.widget.Toast.makeText(appContext, StrAndroid.cacheCleared(language), android.widget.Toast.LENGTH_SHORT).show()
                }
            }
        },
    )
}

/**
 * A one-off view-model factory.
 *
 * Duplicated from MainActivity deliberately rather than shared: a view model
 * that takes its dependencies in its constructor needs one of these, and a
 * single shared helper would have to live somewhere that both the activity and
 * the navigation graph import — which is a module boundary this app does not
 * have yet and does not need for six lines.
 */
inline fun <reified T : ViewModel> viewModelFactory(crossinline create: () -> T) =
    object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <V : ViewModel> create(modelClass: Class<V>): V = create() as V
    }

/**
 * Opens a picker; false when the phone has nothing that answers one — the
 * documents app switched off, some kiosk and TV builds. `launch` throws
 * then, from inside a tap, and uncaught that ends the app.
 */
internal fun <I> ActivityResultLauncher<I>.launchPicker(input: I): Boolean =
    try {
        launch(input)
        true
    } catch (_: ActivityNotFoundException) {
        false
    }

/** How long a reply waits for the workspace's own address before it is prefilled without it. */
private const val MAILBOX_WAIT_MS = 5_000L

/** A picture drawn inside a mail is fetched for the page up to this size… */
private const val INLINE_PICTURE_MAX_BYTES = 10L * 1024 * 1024

/** …and waited for this long before the page leaves it blank. */
private const val INLINE_PICTURE_WAIT_MS = 20_000L

@Composable
fun ProfileRoute(
    api: ServerApi,
    language: Language,
    onBack: () -> Unit,
    /** Super Admin's switches: which of these the operator may change here. */
    config: MobileAppConfig = MobileAppConfig.DEFAULT,
    /**
     * A save went through: the name the rest of the app shows (Settings'
     * header, the sender on a message still sending) is read again.
     */
    onSaved: () -> Unit = {},
    /** The photo as the server now has it — set, replaced or removed here. */
    onAvatarChanged: (String?) -> Unit = {},
) {
    val model: AccountViewModel =
        viewModel(factory = liveLanguage(language).let { l -> viewModelFactory { AccountViewModel(api, language = l) } })
    val form by model.profile.collectAsStateWithLifecycle()
    val context = LocalContext.current
    // Settings' header and a colleague's thread keep their own copy of the
    // photo, which nothing else refreshes: without this a new one changed
    // here would show the old one there until the app restarts. Once the form
    // has read the account, its photo IS the server's, after every upload and
    // removal.
    LaunchedEffect(form.loaded, form.avatarUrl) {
        if (form.loaded) onAvatarChanged(form.avatarUrl)
    }

    // The system Photo Picker on Android 13+, and the documents UI below it —
    // `PickVisualMedia` chooses for us. Neither needs READ_MEDIA_IMAGES: the
    // whole point of the picker is that the operator grants one photograph
    // rather than the app asking to read the gallery.
    val picker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val resolver = context.contentResolver
        // Read, shrunk and re-encoded off the main thread — a camera's HEIC
        // is refused by the server, and its JPEG is far larger than an avatar.
        model.uploadAvatar { com.platform.app.feature.settings.AvatarPhoto.prepare(resolver, uri) }
    }

    Scaffold(
        // The settings page's tone, so its cards read as they do there.
        containerColor = settingsPageColor(),
        topBar = { BackBar(Str.profile(language), language, onBack, settingsPageColor()) },
    ) { padding ->
        ProfileScreen(
            language = language,
            firstName = form.firstName,
            lastName = form.lastName,
            email = form.email,
            phone = form.phone,
            avatarUrl = form.avatarUrl,
            busy = form.busy,
            error = form.error,
            onFirstNameChange = model::setFirstName,
            onLastNameChange = model::setLastName,
            onPhoneChange = model::setPhone,
            onPickAvatar = {
                picker.launchPicker(
                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                )
            },
            onRemoveAvatar = model::removeAvatar,
            onSave = {
                model.saveProfile(
                    nameEditable = config.profileNameEditable,
                    phoneEditable = config.profilePhoneEditable,
                    onDone = onSaved,
                )
            },
            modifier = Modifier.padding(padding),
            nameEditable = config.profileNameEditable,
            phoneEditable = config.profilePhoneEditable,
            photoEditable = config.profilePhotoEditable,
            loaded = form.loaded,
            loadError = form.loadError,
            onRetryLoad = model::loadProfile,
        )
    }
}

/**
 * How this operator wants to be told that something happened.
 *
 * The permission is read fresh on every resume rather than remembered: the
 * operator can leave for the system settings, change it, and come back, and
 * a banner still claiming they are blocked would be the app arguing with
 * the phone.
 */
@Composable
fun NotificationsRoute(
    api: ServerApi,
    language: Language,
    onBack: () -> Unit,
    teamChat: Boolean,
    emailInbox: Boolean,
) {
    val model: NotificationsViewModel =
        viewModel(factory = liveLanguage(language).let { l -> viewModelFactory { NotificationsViewModel(api, l) } })
    val state by model.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

    var granted by remember { mutableStateOf(notificationsAllowed(context)) }
    var refused by remember { mutableStateOf(false) }

    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            granted = notificationsAllowed(context)
        }
    }

    val graph = LocalAppGraph.current
    val ask = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { allowed ->
        granted = allowed
        // The server should know at once: registered when allowed,
        // unregistered when not — not at the next return to the foreground.
        graph?.let { g -> g.appScope.launch { g.push.sync("permission ${if (allowed) "granted" else "denied"}") } }
        // Android shows the dialog once. A no here means the only way back
        // is the system settings page, and the banner has to say so.
        refused = !allowed
    }

    Scaffold(
        // The settings page's tone, so its cards read as they do there.
        containerColor = settingsPageColor(),
        topBar = { BackBar(Str.notifications(language), language, onBack, settingsPageColor()) },
    ) { padding ->
        NotificationsScreen(
            language = language,
            state = state,
            systemPermission = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                SystemNotificationPermission(
                    granted = granted,
                    canAsk = !refused,
                    onAsk = { ask.launch(android.Manifest.permission.POST_NOTIFICATIONS) },
                    onOpenSettings = { openAppNotificationSettings(context) },
                )
            } else {
                // Below API 33 a notification needs no permission, so there
                // is nothing here that could be wrong — and a banner that
                // can never be dismissed is worse than no banner.
                null
            },
            onSet = model::set,
            onRetry = model::load,
            modifier = Modifier.padding(padding),
            teamChat = teamChat,
            emailInbox = emailInbox,
        )
    }
}

/**
 * Whether this phone will deliver a notification at all.
 *
 * `areNotificationsEnabled` rather than a permission check, because they are
 * different questions: the permission covers API 33 and up, but a person on
 * any version can turn the app's notifications off in system settings, and
 * an app that only asks about the permission would call that "allowed".
 */
private fun notificationsAllowed(context: android.content.Context): Boolean =
    NotificationManagerCompat.from(context).areNotificationsEnabled()

/** The system's own page for this app's notifications. */
private fun openAppNotificationSettings(context: android.content.Context) {
    val intent = android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, context.packageName)
        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }
}

@Composable
fun SecurityRoute(
    api: ServerApi,
    language: Language,
    onBack: () -> Unit,
) {
    val graph = LocalAppGraph.current
    val model: AccountViewModel =
        viewModel(factory = liveLanguage(language).let { l ->
            viewModelFactory { AccountViewModel(api, deviceId = { graph?.push?.deviceId() }, language = l) }
        })
    val form by model.security.collectAsStateWithLifecycle()

    Scaffold(
        // The settings page's tone, so its cards read as they do there.
        containerColor = settingsPageColor(),
        topBar = { BackBar(Str.security(language), language, onBack, settingsPageColor()) },
    ) { padding ->
        SecurityScreen(
            language = language,
            currentPassword = form.currentPassword,
            newPassword = form.newPassword,
            sessions = form.sessions,
            currentSessionId = form.currentSessionId,
            busy = form.busy,
            message = form.message,
            isError = form.isError,
            onCurrentPasswordChange = model::setCurrentPassword,
            onNewPasswordChange = model::setNewPassword,
            onChangePassword = model::changePassword,
            onRevoke = model::revoke,
            onRevokeOthers = model::revokeOthers,
            modifier = Modifier.padding(padding),
        )
    }
}

@Composable
fun DeleteAccountRoute(
    appState: AppState,
    api: ServerApi,
    language: Language,
    onBack: () -> Unit,
    onOpenSupportChat: () -> Unit,
) {
    val model: DeleteAccountViewModel =
        viewModel(factory = liveLanguage(language).let { l ->
            viewModelFactory { DeleteAccountViewModel(api, onDeleted = appState::accountWasDeleted, language = l) }
        })
    val form by model.form.collectAsStateWithLifecycle()
    // Where an owner goes to hand their workspace over: offered on the same
    // terms as Settings' own row.
    val support: com.platform.app.feature.support.SupportStatusViewModel = viewModel(
        key = "settings-support",
        factory = viewModelFactory { com.platform.app.feature.support.SupportStatusViewModel(api) },
    )
    val status by support.status.collectAsStateWithLifecycle()
    val signals = rememberSupportSignals()
    val lifecycle = LocalLifecycleOwner.current
    LaunchedEffect(lifecycle, signals) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { support.follow(signals) }
    }
    val config by appState.appConfig.collectAsStateWithLifecycle()

    Scaffold(
        containerColor = settingsPageColor(),
        topBar = { BackBar(Str.deleteAccount(language), language, onBack, settingsPageColor()) },
    ) { padding ->
        DeleteAccountScreen(
            language = language,
            form = form,
            onPasswordChange = model::setPassword,
            onAsk = model::ask,
            onConfirm = model::delete,
            onDismiss = model::dismiss,
            onOpenSupport = onOpenSupportChat.takeIf { config.showSupport && status?.shown == true },
            modifier = Modifier.padding(padding),
        )
    }
}

@Composable
fun BlockedVisitorsRoute(api: ServerApi, workspaceId: String?, language: Language, onBack: () -> Unit) {
    Scaffold(
        containerColor = settingsPageColor(),
        topBar = { BackBar(Str.blockedVisitors(language), language, onBack, settingsPageColor()) },
    ) { padding ->
        if (workspaceId == null) return@Scaffold
        val model: BlockedVisitorsViewModel = viewModel(
            key = "blocked-$workspaceId",
            factory = liveLanguage(language).let { l -> viewModelFactory { BlockedVisitorsViewModel(api, workspaceId, l) } },
        )
        val state by model.state.collectAsStateWithLifecycle()
        BlockedVisitorsScreen(language, state, model::unblock, model::load, Modifier.padding(padding))
    }
}

/** The bar every pushed screen wears: a title and a way back. */
@Composable
private fun BackBar(
    title: String,
    language: Language,
    onBack: () -> Unit,
    containerColor: Color = MaterialTheme.colorScheme.surface,
) {
    DetailTopBar(
        title = title,
        backLabel = StrAndroid.back(language),
        onBack = onBack,
        containerColor = containerColor,
    )
}

/**
 * What came back from a picker, or why nothing will be sent.
 *
 * A sealed answer rather than a nullable triple because the three ways this
 * fails are three different sentences to the operator, and a null could only
 * ever produce one of them.
 */
internal sealed interface PickedFile {
    data class Ready(val bytes: ByteArray, val fileName: String, val mimeType: String) : PickedFile

    /** Larger than the server takes: `HARD_MAX_BYTES`, or the caller's own limit. */
    data object TooLarge : PickedFile

    /** A type the server's allowlist does not carry. */
    data object NotAllowed : PickedFile

    /** The provider would not open it — an offline cloud document, usually. */
    data object Unreadable : PickedFile
}

/**
 * The bytes behind a picked file, with a name and a type for them.
 *
 * Read here and now rather than handed on as a URI: the permission a picker
 * grants is scoped to this callback, so a coroutine that opened the stream
 * later would be holding a handle it is no longer allowed to open.
 *
 * The size and the type are checked here too, against the same numbers the
 * server enforces. Sending a 40 MB video and letting the upload come back 400
 * costs the operator the wait and tells them nothing they can act on; iOS
 * refuses both before the upload too (`Composer.swift`). [maxBytes] is for
 * an endpoint with a lower limit of its own — platform support takes 2 MB.
 */
internal suspend fun readPickedFileOffMain(
    context: android.content.Context,
    uri: android.net.Uri,
    maxBytes: Int = AttachmentRules.MAX_BYTES,
): PickedFile = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { readPickedFile(context, uri, maxBytes) }

internal fun readPickedFile(
    context: android.content.Context,
    uri: android.net.Uri,
    maxBytes: Int = AttachmentRules.MAX_BYTES,
): PickedFile {
    val resolver = context.contentResolver
    val mime = AttachmentRules.canonicalMime(resolver.getType(uri)) ?: return PickedFile.NotAllowed

    // Asked before the read, so an oversized file is refused without pulling
    // it through memory first.
    val declared = runCatching {
        resolver.openAssetFileDescriptor(uri, "r")?.use { it.length }
    }.getOrNull()
    if (declared != null && declared > maxBytes) return PickedFile.TooLarge

    val bytes = runCatching { resolver.openInputStream(uri)?.use { it.readBytes() } }
        .getOrNull() ?: return PickedFile.Unreadable
    if (bytes.size > maxBytes) return PickedFile.TooLarge

    return PickedFile.Ready(
        bytes = bytes,
        fileName = AttachmentRules.sendableFileName(displayName(resolver, uri), mime, "photo"),
        mimeType = mime,
    )
}

/**
 * The name the operator knows the file by.
 *
 * `Uri.lastPathSegment` is not it: a document from the Storage Access
 * Framework answers `primary:Download/report.pdf` and a photo from the
 * system picker answers `1000000034`, so an attachment named from it arrives
 * in the thread called "1000000034" with no extension on it. `DISPLAY_NAME`
 * is the column every `OpenableColumns` provider is required to answer.
 */
private fun displayName(
    resolver: android.content.ContentResolver,
    uri: android.net.Uri,
): String? = runCatching {
    resolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            cursor.getString(0)?.takeIf { it.isNotBlank() }
        }
}.getOrNull()

/** What to tell the operator about a file that will not be sent. */
internal fun PickedFile.problemText(language: Language): String? = when (this) {
    is PickedFile.Ready -> null
    PickedFile.TooLarge -> Str.fileTooLarge(language)
    PickedFile.NotAllowed -> Str.fileTypeNotAllowed(language)
    PickedFile.Unreadable -> Str.attachmentFailed(language)
}

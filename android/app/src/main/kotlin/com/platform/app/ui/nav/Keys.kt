package com.platform.app.ui.nav

import androidx.navigation3.runtime.NavKey
import com.platform.app.ui.AppTab
import kotlinx.serialization.Serializable

/**
 * Every place the shell can be, as Navigation 3 keys.
 *
 * A back stack is a list of these, owned by the app rather than hidden in a
 * controller — which is what lets one stack drive both a phone, where a chat
 * covers the inbox, and a tablet, where the inbox and the chat sit side by
 * side. `@Serializable` so a stack survives the process being killed in the
 * background: an operator who comes back to the app finds the conversation
 * they left, not the inbox.
 *
 * Only screens that exist have a key. Declaring one for a screen nobody has
 * written yet is a constant that compiles, reads like a plan, and navigates
 * to nothing.
 */
@Serializable
sealed interface Screen : NavKey {
    /** The tab whose stack this screen lives in. */
    val tab: AppTab
}

@Serializable data object InboxKey : Screen { override val tab get() = AppTab.INBOX }

@Serializable data class ChatKey(val conversationId: String) : Screen {
    override val tab get() = AppTab.INBOX
}

/** A call-centre call that rang this phone; [answer] when Answer was already pressed. */
@Serializable data class IncomingCallKey(
    val callId: String,
    val workspaceId: String,
    val channel: String,
    val caller: String,
    val answer: Boolean,
    /** When the ring runs out, epoch seconds; 0 when unknown. */
    val expiresAt: Long = 0,
) : Screen {
    override val tab get() = AppTab.INBOX
}

@Serializable data class CallKey(val conversationId: String, val channel: String) : Screen {
    override val tab get() = AppTab.INBOX
}

/**
 * A colleague call: one placed from their thread ([callId] null — the server
 * has not named it yet), or one that rang this phone ([callId] set; [answer]
 * when Answer was already pressed on the ring). What the thread or the ring
 * knew of the colleague rides along, so the screen has their name and face
 * before the server's first answer.
 */
@Serializable data class TeamCallKey(
    val workspaceId: String,
    val peerId: String,
    val peerName: String,
    val peerAvatarUrl: String? = null,
    val channel: String,
    val callId: String? = null,
    val answer: Boolean = false,
) : Screen {
    override val tab get() = AppTab.INBOX

    val incoming: Boolean get() = callId != null
}

/**
 * A colleague's thread. The colleagues' chats are an inbox in the Inbox tab
 * (the strip's Colleagues), not a screen of their own — which is where the
 * console keeps them, and what makes Back from a thread land on that list.
 */
@Serializable data class TeamThreadKey(val peerId: String) : Screen {
    override val tab get() = AppTab.INBOX
}

@Serializable data object EmailKey : Screen { override val tab get() = AppTab.INBOX }

/**
 * A mail thread, in [mailbox] (`gmail`, `yahoo`) — null for the workspace's
 * default one — as [folder] shows it (`spam`, `drafts`, …; null is the inbox).
 */
@Serializable data class EmailThreadKey(val threadId: String, val mailbox: String? = null, val folder: String? = null) : Screen {
    override val tab get() = AppTab.INBOX
}

/**
 * The mail composer. With a thread and a mode it is a reply, a reply to all
 * or a forward of that thread; with neither, a new mail.
 */
@Serializable data class EmailComposeKey(
    val sourceThreadId: String? = null,
    val mode: String? = null,
    /** The mailbox it is written from; null for the workspace's default one. */
    val mailbox: String? = null,
    /** The folder the thread was opened from: Spam and Trash show messages the inbox does not. */
    val folder: String? = null,
) : Screen {
    override val tab get() = AppTab.INBOX
}

/**
 * The visitor of an open chat, as a contact — opened from the face or the
 * name in the chat, and kept on the inbox's stack so Back returns to the
 * chat rather than to the address book.
 *
 * It carries what the chat already knows about the contact, so the page has
 * something to show even when the address book was never loaded (or the plan
 * has no Contacts tab); the address book's fuller row wins when it is there.
 */
@Serializable data class VisitorKey(
    val conversationId: String,
    val contactId: String?,
    val name: String?,
    val email: String?,
    val avatarUrl: String?,
    val visitorCode: String?,
) : Screen {
    override val tab get() = AppTab.INBOX
}

@Serializable data object ContactsKey : Screen { override val tab get() = AppTab.CONTACTS }

@Serializable data class ContactKey(val contactId: String) : Screen {
    override val tab get() = AppTab.CONTACTS
}

/** Who is on the site now: the list, or the map. */
@Serializable data object VisitorsKey : Screen { override val tab get() = AppTab.VISITORS }

/** One live visitor, by their session id. */
@Serializable data class LiveVisitorKey(val sessionId: String) : Screen {
    override val tab get() = AppTab.VISITORS
}

/**
 * A chat opened from the Visitors tab. On that tab's stack, so Back returns
 * to the visitor rather than to the inbox.
 */
@Serializable data class VisitorChatKey(val conversationId: String) : Screen {
    override val tab get() = AppTab.VISITORS
}

/** Website analytics: the range and the reports to pick from. */
@Serializable data object AnalyticsKey : Screen { override val tab get() = AppTab.ANALYTICS }

/** One report, by its section's wire name. */
@Serializable data class AnalyticsSectionKey(val section: String) : Screen {
    override val tab get() = AppTab.ANALYTICS
}

@Serializable data object SettingsKey : Screen { override val tab get() = AppTab.SETTINGS }

@Serializable data object ProfileKey : Screen { override val tab get() = AppTab.SETTINGS }

@Serializable data object SecurityKey : Screen { override val tab get() = AppTab.SETTINGS }

@Serializable data object DeleteAccountKey : Screen { override val tab get() = AppTab.SETTINGS }

@Serializable data object BlockedVisitorsKey : Screen { override val tab get() = AppTab.SETTINGS }

@Serializable data object NotificationsKey : Screen { override val tab get() = AppTab.SETTINGS }

/** Online support: the open conversation with the platform's team, or a fresh start. */
@Serializable data object SupportChatKey : Screen { override val tab get() = AppTab.SETTINGS }

/** Online support's conversations that ended, the newest first. */
@Serializable data object SupportClosedKey : Screen { override val tab get() = AppTab.SETTINGS }

/** One closed support conversation, read back. */
@Serializable data class SupportClosedConversationKey(val conversationId: String) : Screen {
    override val tab get() = AppTab.SETTINGS
}

/** The root of each tab's stack. */
val AppTab.root: Screen
    get() = when (this) {
        AppTab.INBOX -> InboxKey
        AppTab.CONTACTS -> ContactsKey
        AppTab.VISITORS -> VisitorsKey
        AppTab.ANALYTICS -> AnalyticsKey
        AppTab.SETTINGS -> SettingsKey
    }

/**
 * The roots — a tab rather than something pushed on top of one. On a phone
 * the navigation bar shows on these and nowhere else: a pushed screen is a
 * full-screen task, and a bar under a composer is in the way.
 */
fun Screen.isRoot(): Boolean = this == tab.root

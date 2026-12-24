package com.platform.app.ui.nav

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.rememberNavBackStack
import com.platform.app.feature.call.ActiveCallStage
import com.platform.app.ui.AppTab

/**
 * One back stack per tab, and which tab is in front.
 *
 * Each tab keeps its own stack, so a chat opened in the inbox is still open
 * after a visit to Settings — what Navigation Compose's nested graphs with
 * `saveState` give, here as plain lists the app owns. The stacks are
 * `rememberNavBackStack`s, so they survive the process being killed.
 *
 * Which tab is in front is not held here: [AppState] owns it, because the
 * plan decides which tabs exist and a notification tap decides which one
 * opens.
 */
@Stable
class Navigator internal constructor(
    private val stacks: Map<AppTab, NavBackStack<NavKey>>,
    private val currentTab: () -> AppTab,
    private val selectTab: (AppTab) -> Unit,
    /**
     * Where the call of a call's screen stands, as its session says it;
     * null while it has not said yet (the screen has only just opened).
     */
    private val callStage: (Screen) -> ActiveCallStage? = { null },
) {
    val tab: AppTab get() = currentTab()

    fun stack(tab: AppTab): NavBackStack<NavKey> = stacks.getValue(tab)

    /** The stack in front. */
    val current: NavBackStack<NavKey> get() = stack(tab)

    /**
     * A call's screen taken off the display with the call still on (its
     * minimise button, or Back during the call). It stays where it was on its
     * stack — which is what keeps its session, and so the call, alive — but
     * is not drawn ([displayed]), not on top ([top]) and not popped by Back:
     * the rest of the app is used as if it were not there, with the call in
     * a bubble over it, until the bubble (or the picture-in-picture window)
     * brings it back with [raise]. A ring answered during a call makes two:
     * the newest taken off is the one in the bubble ([minimised]), and the
     * other has it once that one is brought back or over.
     */
    private var aside: List<Screen> by mutableStateOf(emptyList())

    /** The call in the bubble, if any. */
    val minimised: Screen? get() = aside.lastOrNull()

    /** Whether [key] is a call taken off the display, and so not drawn. */
    fun isMinimised(key: NavKey?): Boolean = key in aside

    /** The screen on top of the stack in front. */
    val top: Screen? get() = current.lastOrNull { !isMinimised(it) } as? Screen

    /**
     * Whether the inbox itself is what the operator is looking at, with
     * nothing opened from it and no call on: the only moment a full-screen
     * promotion may stand over the app. Beside an open conversation, on a
     * tablet, the inbox is drawn too, but the conversation is in front.
     */
    val inboxInFront: Boolean get() = top == InboxKey && !holdsCall

    /** [tab]'s stack as it is drawn: everything but a minimised call. */
    fun displayed(tab: AppTab): List<NavKey> = stack(tab).filterNot(::isMinimised)

    /**
     * Takes [screen], a call, off the display and leaves its call on. The
     * screen under it shows again; with nothing under it but the tab's root,
     * the root.
     */
    fun minimise(screen: Screen) {
        if (!screen.isCall() || screen !in stack(screen.tab)) return
        aside = aside - screen + screen
    }

    /**
     * Takes [screen] off its stack, wherever it is on it — a call's screen
     * closing itself: Done, or on its own once the call is over. Unlike
     * [back], never another screen: one that has come over the call since
     * (another call's ring, say) stays. Nothing happens for a screen no
     * longer there, so closing twice is closing once, and a tab's root is
     * never closed.
     */
    fun close(screen: Screen): Boolean {
        if (screen.isRoot()) return false
        val stack = stack(screen.tab)
        if (screen !in stack) return false
        Snapshot.withMutableSnapshot {
            aside = aside - screen
            stack.remove(screen)
        }
        return true
    }

    /**
     * Whether a call's screen — ringing, or on — is on any stack, whichever
     * tab is in front: what keeps the lock card (the plan with the mobile app
     * off) from covering a call that was already there. A lock never cuts a
     * call (docs/operations/MOBILE_APP_PLAN.md).
     */
    val holdsCall: Boolean get() = stacks.values.any { stack -> stack.any { (it as? Screen)?.isCall() == true } }

    /**
     * Opens a screen, in its own tab.
     *
     * A screen of the kind already on top replaces it instead of stacking a
     * second one: opening another conversation from the list beside an open
     * chat, on a tablet, swaps the chat rather than burying it, so Back goes
     * to the list and not through every conversation looked at.
     *
     * A call's screen is never replaced, which would end the call: another
     * ring opens over it, and leaving that ring returns to the call. Only one
     * that is over gives way. A call already on the stack is brought up
     * rather than opened twice; an Answer for a ring not yet answered takes
     * that ring's place, and answers.
     */
    fun open(screen: Screen) {
        if (screen.isCall()) callsThisProcess += screen
        if (screen.tab != tab) selectTab(screen.tab)
        val stack = stack(screen.tab)
        val opened = stack.firstOrNull { screen.isSameCall(it) } as? Screen
        if (opened != null) {
            val stage = callStage(opened)
            val answers = (screen as? IncomingCallKey)?.answer == true && stage?.minimisable != true
            if (screen == opened || !(answers || stage == ActiveCallStage.OVER)) return raise(opened)
            Snapshot.withMutableSnapshot {
                stack.remove(opened)
                stack.add(screen)
            }
            return
        }
        // What is drawn on top: a minimised call is not.
        val at = stack.indexOfLast { !isMinimised(it) }
        val last = stack.getOrNull(at) as? Screen
        when {
            last == screen -> Unit
            last != null && last::class == screen::class && !screen.isRoot() && !last.holdsItsCall() -> stack[at] = screen
            else -> stack.add(screen)
        }
    }

    /** A call's screen whose call is not over: taken off its stack, it would end that call. */
    private fun Screen.holdsItsCall(): Boolean = isCall() && callStage(this) != ActiveCallStage.OVER

    /**
     * Brings [screen], already on its tab's stack, to the front: the same
     * entry — its view model, and the call running in it — rather than a new
     * one opened over it. Moved in one snapshot, so composition never sees
     * the entry leave the stack, which would clear its view model. Nothing
     * happens for a screen that is not on the stack.
     */
    fun raise(screen: Screen) {
        val stack = stack(screen.tab)
        val at = stack.indexOf(screen)
        if (at < 0) return
        aside = aside - screen
        if (screen.tab != tab) selectTab(screen.tab)
        if (at == stack.lastIndex) return
        Snapshot.withMutableSnapshot {
            stack.removeAt(at)
            stack.add(screen)
        }
    }

    /**
     * A tab in the bar was tapped. Tapping the tab already in front goes back
     * to its root — the platform's convention, and the quickest way out of a
     * deep thread.
     */
    fun select(tab: AppTab) {
        if (tab == this.tab) {
            popToRoot(tab)
        } else {
            selectTab(tab)
        }
    }

    /**
     * [tab] back at its root. Going there is not hanging up: a call placed or
     * answered is taken off the display into its bubble, and a ring keeps its
     * screen, on top, until it is answered or declined. Only a call that is
     * over goes with the rest.
     */
    fun popToRoot(tab: AppTab) {
        val stack = stack(tab)
        Snapshot.withMutableSnapshot {
            for (i in stack.lastIndex downTo 1) {
                val screen = stack[i] as? Screen
                if (screen == null || !screen.holdsItsCall()) {
                    aside = aside.filterNot { it == screen }
                    stack.removeAt(i)
                }
            }
            stack.filterIsInstance<Screen>()
                .filter { !isMinimised(it) && callStage(it)?.minimisable == true }
                .forEach(::minimise)
        }
    }

    /**
     * Back. Pops the stack in front; at the root of a tab other than the
     * inbox, goes to the inbox — the start of the app. Returns false only at
     * the inbox's root, where Back leaves the app.
     */
    fun back(): Boolean {
        val stack = current
        // The last screen drawn, never a minimised call under it.
        val last = stack.indexOfLast { !isMinimised(it) }
        return when {
            last > 0 -> {
                stack.removeAt(last)
                true
            }
            tab != AppTab.INBOX -> {
                selectTab(AppTab.INBOX)
                true
            }
            else -> false
        }
    }
}

/**
 * The call screens opened in this process — the only ones a saved stack may
 * bring back. See [rememberNavigator].
 */
private val callsThisProcess = mutableSetOf<Screen>()

internal fun Screen.isCall(): Boolean = this is CallKey || this is IncomingCallKey || this is TeamCallKey

/** Whether [other] is the screen of the same call: that very one, or a ring's before or after its Answer. */
private fun Screen.isSameCall(other: NavKey): Boolean =
    isCall() && (this == other || (this is IncomingCallKey && other is IncomingCallKey && callId == other.callId))

@Composable
fun rememberNavigator(
    currentTab: () -> AppTab,
    selectTab: (AppTab) -> Unit,
    callStage: (Screen) -> ActiveCallStage?,
): Navigator {
    val inbox = rememberNavBackStack(InboxKey)
    // A call does not survive its process: the room, the microphone and the
    // ring are gone with it. Brought back by the saved stack after the system
    // killed the app in the background, a call screen would dial the visitor
    // again (CallRoute starts a call; IncomingCallKey(answer = true) answers
    // a ring long over; TeamCallKey rings a colleague again). One opened in
    // this process is still live — the stack
    // came back from a configuration change and its call with it — and stays.
    // Before anything composes the stack, so no call screen starts first.
    remember(inbox) { inbox.removeAll { (it as? Screen)?.isCall() == true && it !in callsThisProcess } }
    val contacts = rememberNavBackStack(ContactsKey)
    val visitors = rememberNavBackStack(VisitorsKey)
    val analytics = rememberNavBackStack(AnalyticsKey)
    val settings = rememberNavBackStack(SettingsKey)
    return remember(inbox, contacts, visitors, analytics, settings) {
        Navigator(
            stacks = mapOf(
                AppTab.INBOX to inbox,
                AppTab.CONTACTS to contacts,
                AppTab.VISITORS to visitors,
                AppTab.ANALYTICS to analytics,
                AppTab.SETTINGS to settings,
            ),
            currentTab = currentTab,
            selectTab = selectTab,
            callStage = callStage,
        )
    }
}

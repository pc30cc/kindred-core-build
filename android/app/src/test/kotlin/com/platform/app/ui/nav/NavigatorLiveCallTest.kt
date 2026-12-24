package com.platform.app.ui.nav

import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import com.platform.app.feature.call.ActiveCallStage
import com.platform.app.ui.AppTab
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A call's screen holds its session: the screen leaving its stack ends the
 * call. So nothing but the call's own end, or the member's own button, takes
 * it off — not another ring, not a tab, not another workspace.
 */
class NavigatorLiveCallTest {
    private val inbox = NavBackStack<NavKey>(InboxKey)

    private val stages = mutableMapOf<Screen, ActiveCallStage>()

    private val navigator = Navigator(
        stacks = AppTab.entries.associateWith { tab -> if (tab == AppTab.INBOX) inbox else NavBackStack<NavKey>(tab.root) },
        currentTab = { AppTab.INBOX },
        selectTab = {},
        callStage = { stages[it] },
    )

    private fun ring(id: String, answer: Boolean = false) =
        IncomingCallKey(callId = id, workspaceId = "ws-1", channel = "audio", caller = "Nia", answer = answer)

    private val a = ring("a", answer = true)
    private val b = ring("b", answer = true)

    @Test
    fun `a second ring opens over the call in progress, and leaving it returns to the call`() {
        navigator.open(a)
        stages[a] = ActiveCallStage.LIVE
        navigator.open(ring("b"))
        assertEquals(listOf(InboxKey, a, ring("b")), inbox.toList())
        assertEquals(ring("b"), navigator.top)

        navigator.close(ring("b"))
        assertEquals(a, navigator.top)
    }

    /** What a full-screen promotion waits for (docs of PromotionCenter: never from a chat or a call). */
    @Test
    fun `the inbox is in front only with nothing opened from it and no call on`() {
        assertTrue(navigator.inboxInFront)

        navigator.open(ChatKey("c-1"))
        assertFalse("beside a conversation, on a tablet, it is only the list", navigator.inboxInFront)
        navigator.back()
        assertTrue(navigator.inboxInFront)

        navigator.open(a)
        stages[a] = ActiveCallStage.LIVE
        assertFalse(navigator.inboxInFront)
        navigator.minimise(a)
        assertEquals(InboxKey, navigator.top)
        assertFalse("the call in the bubble is still on", navigator.inboxInFront)
        navigator.close(a)
        assertTrue(navigator.inboxInFront)
    }

    @Test
    fun `a call that is over gives way to the next one`() {
        navigator.open(a)
        stages[a] = ActiveCallStage.OVER
        navigator.open(ring("b"))

        assertEquals(listOf(InboxKey, ring("b")), inbox.toList())
    }

    @Test
    fun `Answer pressed for a ring already open is one screen, the one that answers`() {
        navigator.open(ring("a"))
        stages[ring("a")] = ActiveCallStage.RINGING_HERE
        navigator.open(ring("b"))
        navigator.open(a)

        assertEquals(listOf(InboxKey, ring("b"), a), inbox.toList())
    }

    @Test
    fun `a call already answered is brought up, never opened again`() {
        navigator.open(ring("a"))
        stages[ring("a")] = ActiveCallStage.LIVE
        navigator.open(ChatKey("c-1"))
        navigator.open(a)

        assertEquals(listOf(InboxKey, ChatKey("c-1"), ring("a")), inbox.toList())
    }

    @Test
    fun `the same visitor call asked for while it is minimised is the same call`() {
        val call = CallKey("c-1", "audio")
        navigator.open(ChatKey("c-1"))
        navigator.open(call)
        navigator.minimise(call)
        navigator.open(call)

        assertEquals(listOf(InboxKey, ChatKey("c-1"), call), inbox.toList())
        assertEquals(call, navigator.top)
    }

    @Test
    fun `going back to the root puts the call in its bubble`() {
        navigator.open(a)
        stages[a] = ActiveCallStage.LIVE
        navigator.open(ChatKey("c-1"))
        navigator.popToRoot(AppTab.INBOX)

        assertEquals(listOf(InboxKey, a), inbox.toList())
        assertEquals(a, navigator.minimised)
        assertEquals(InboxKey, navigator.top)
    }

    @Test
    fun `going back to the root leaves a ring on its own screen`() {
        navigator.open(ring("a"))
        stages[ring("a")] = ActiveCallStage.RINGING_HERE
        navigator.popToRoot(AppTab.INBOX)

        assertEquals(ring("a"), navigator.top)
        assertNull(navigator.minimised)
    }

    @Test
    fun `going back to the root takes a call that is over with the rest`() {
        navigator.open(a)
        stages[a] = ActiveCallStage.OVER
        navigator.popToRoot(AppTab.INBOX)

        assertEquals(listOf<NavKey>(InboxKey), inbox.toList())
    }

    @Test
    fun `two calls taken off the display leave the app, and take the bubble in turn`() {
        navigator.open(a)
        navigator.open(b)
        navigator.minimise(b)
        assertEquals(a, navigator.top)
        navigator.minimise(a)
        assertEquals(InboxKey, navigator.top)
        assertEquals(listOf<NavKey>(InboxKey), navigator.displayed(AppTab.INBOX))
        assertEquals(a, navigator.minimised)

        navigator.close(a)
        assertEquals(b, navigator.minimised)
        navigator.raise(b)
        assertEquals(b, navigator.top)
        assertNull(navigator.minimised)
    }
}

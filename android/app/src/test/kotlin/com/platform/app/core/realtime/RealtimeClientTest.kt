package com.platform.app.core.realtime

import com.platform.app.core.Diag
import com.platform.app.core.model.RealtimeConnect
import com.platform.app.core.model.RealtimePolicy
import com.platform.app.core.model.RealtimeSubscribe
import com.platform.app.core.net.ApiError
import com.platform.app.core.sync.RealtimeHealth
import com.platform.app.testing.FakeCentrifugo
import com.platform.app.testing.RecordingSink
import com.platform.app.testing.ScriptedApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import kotlin.random.Random

/**
 * The socket's life: the frames it sends, what it delivers, how it comes
 * back after losing the connection — and that it stops when told to.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RealtimeClientTest {

    private val api = ScriptedApi()
    private val server = FakeCentrifugo()
    private val sink = RecordingSink()

    /** Jitter pinned to the middle of its range, so backoff is exact. */
    private val noJitter = object : Random() {
        override fun nextBits(bitCount: Int): Int = 0
        override fun nextDouble(): Double = 0.5
    }

    private fun TestScope.client() = RealtimeClient(
        api = api,
        transport = server.transport,
        sink = sink,
        clock = { currentTime },
        random = noJitter,
        diag = Diag.Silent,
    )

    /** A server that pings every 25 s, as Centrifugo's `websocket_ping_interval` does. */
    private fun TestScope.keepAlive() {
        backgroundScope.launch {
            while (true) {
                delay(25_000)
                server.sockets.lastOrNull()?.ping()
            }
        }
    }

    private fun TestScope.start(): Job {
        val client = client()
        val job = backgroundScope.launch { client.run("ws-1") }
        runCurrent()
        return job
    }

    @Test
    fun `connects with the platform's tokens and subscribes to the inbox and presence`() = runTest {
        start()

        val socket = server.latest
        assertEquals(listOf("wss://rt.test/connection/websocket"), server.openedUrls)
        assertTrue(socket.sent[0].contains("\"connect\"") && socket.sent[0].contains("connection-token"))
        assertEquals("ws:ws-1:inbox", socket.subscribes[0]["channel"].toString().trim('"'))
        assertTrue(socket.sent[1].contains("inbox-token"))
        assertEquals("ws:ws-1:operators", socket.subscribes[1]["channel"].toString().trim('"'))
        assertEquals(listOf("initial"), api.connectIntents)
        assertEquals(RealtimeHealth.CONNECTED, sink.health.last())
    }

    @Test
    fun `a message publication reaches the app as a message, an event as an event`() = runTest {
        start()
        server.publish("ws:ws-1:inbox", server.messageData("m-1", "c-1", "hello"))
        server.publish("ws:ws-1:inbox", server.eventData("conversation_updated", "c-2"))
        runCurrent()

        assertEquals("hello", sink.messages.single().body)
        assertEquals("c-1", sink.messages.single().conversationId)
        assertEquals("conversation_updated", sink.events.single().kind)
    }

    @Test
    fun `a repeated publication is delivered once, a changed one again`() = runTest {
        start()
        val card = server.messageData("m-1", "c-1", "call", extra = ""","metadata":{"status":"ringing"}""")
        val answered = server.messageData("m-1", "c-1", "call", extra = ""","metadata":{"status":"answered"}""")
        server.publish("ws:ws-1:inbox", card)
        server.publish("ws:ws-1:inbox", card)
        server.publish("ws:ws-1:inbox", answered)
        runCurrent()

        assertEquals(2, sink.messages.size)
    }

    @Test
    fun `presence traffic is not the inbox's business`() = runTest {
        start()
        server.publish("ws:ws-1:operators", server.messageData("m-1", "c-1", "not for the inbox"))
        runCurrent()
        assertTrue(sink.messages.isEmpty())
    }

    @Test
    fun `the operator's own channel is joined when the server offers it, and its team events reach the app`() = runTest {
        api.userAnswer = RealtimeSubscribe(vendor = "centrifugo", channel = "ws:ws-1:user:u-1", token = "user-token")
        start()

        val socket = server.latest
        assertEquals("ws:ws-1:user:u-1", socket.subscribes[2]["channel"].toString().trim('"'))
        server.publish(
            "ws:ws-1:user:u-1",
            """{"type":"event","payload":{"kind":"team_message","workspace_id":"ws-1","message_id":"tm-1","sender_id":"u-2","recipient_id":"u-1"}}""",
        )
        runCurrent()

        val event = sink.events.single()
        assertEquals("team_message", event.kind)
        assertEquals("u-2", event.senderId)
        assertEquals("u-1", event.recipientId)
    }

    @Test
    fun `a server without the operator's channel keeps the session it had`() = runTest {
        start()
        assertEquals(2, server.latest.subscribes.size)
        assertEquals(RealtimeHealth.CONNECTED, sink.health.last())
    }

    /** A role without an Inbox: refused the inbox channel, granted the other two. */
    private fun withoutInbox() {
        api.failInbox = ApiError.Server(403, "inbox_not_allowed")
        api.userAnswer = RealtimeSubscribe(vendor = "centrifugo", channel = "ws:ws-1:user:u-1", token = "user-token")
    }

    @Test
    fun `a member without an Inbox still gets team chat and colleague calls live`() = runTest {
        withoutInbox()
        keepAlive()
        start()

        assertEquals(
            listOf("ws:ws-1:operators", "ws:ws-1:user:u-1"),
            server.latest.subscribes.map { it["channel"].toString().trim('"') },
        )
        server.publish(
            "ws:ws-1:user:u-1",
            """{"type":"event","payload":{"kind":"team_call","workspace_id":"ws-1","call_id":"call-1"}}""",
        )
        runCurrent()
        assertEquals("team_call", sink.events.single().kind)
        // The queue is not carried by this socket: its poll keeps its pace.
        assertEquals(RealtimeHealth.DEGRADED, sink.health.last())

        advanceTimeBy(20 * 60_000L)
        assertEquals("one connection, not a loop", 1, api.connectIntents.size)
        assertEquals(1, api.inboxAsks)
    }

    @Test
    fun `a refused inbox channel is not asked for on every reconnect, and is again later`() = runTest {
        withoutInbox()
        keepAlive()
        start()
        server.latest.drop()
        advanceTimeBy(1_001)
        assertEquals(2, server.sockets.size)
        assertEquals(1, api.inboxAsks)

        // The member was given an Inbox meanwhile.
        api.failInbox = null
        advanceTimeBy(300_000)
        server.latest.drop()
        advanceTimeBy(1_001)
        assertEquals(2, api.inboxAsks)
        assertEquals("ws:ws-1:inbox", server.latest.subscribes.first()["channel"].toString().trim('"'))
        assertEquals(RealtimeHealth.CONNECTED, sink.health.last())
        assertEquals("the queue is read once for the gap", listOf(false), sink.reconnects)
    }

    @Test
    fun `a member granted no channel at all asks again after the long wait`() = runTest {
        withoutInbox()
        api.userAnswer = RealtimeSubscribe(vendor = "disabled")
        api.presenceAnswer = RealtimeSubscribe(vendor = "disabled")
        start()
        assertTrue(server.sockets.isEmpty())
        advanceTimeBy(299_000)
        assertEquals(1, api.connectIntents.size)
        advanceTimeBy(1_001)
        assertEquals(2, api.connectIntents.size)
    }

    /** Only the server's own "no" is an answer: a request that failed is tried again soon. */
    @Test
    fun `without an inbox channel, a failed request for the member's own is a failed attempt`() = runTest {
        withoutInbox()
        api.failUser = ApiError.Transport()
        start()
        assertTrue(server.sockets.isEmpty())
        api.failUser = null
        advanceTimeBy(1_001)
        assertEquals(1, server.sockets.size)
    }

    @Test
    fun `any other failure of the inbox channel is still a failed attempt`() = runTest {
        api.failInbox = ApiError.Server(500, null)
        start()
        assertTrue(server.sockets.isEmpty())
        api.failInbox = null
        advanceTimeBy(1_001)
        assertEquals(1, server.sockets.size)
        assertEquals(RealtimeHealth.CONNECTED, sink.health.last())
    }

    @Test
    fun `a ping is answered with a pong`() = runTest {
        start()
        server.latest.ping()
        server.latest.ping()
        runCurrent()
        assertEquals(2, server.latest.pongs)
    }

    @Test
    fun `a dropped socket comes back after its backoff, resuming where it left off`() = runTest {
        start()
        server.publish("ws:ws-1:inbox", server.eventData("conversation_updated", "c-1"))
        runCurrent()
        server.latest.drop()
        runCurrent()

        advanceTimeBy(999)
        assertEquals(1, server.sockets.size)
        advanceTimeBy(2)
        assertEquals(2, server.sockets.size)

        val resume = server.latest.subscribes.first()
        assertEquals("true", resume["recover"].toString())
        assertEquals("1", resume["offset"].toString())
        assertEquals("\"epoch-1\"", resume["epoch"].toString())
        assertEquals(listOf("initial", "reconnect"), api.connectIntents)
        assertEquals(listOf(true), sink.reconnects)
    }

    /**
     * The first subscribe has nothing to recover from, so what was published
     * before it is only found by a read — which the sink is told to make.
     * A later session is a reconnect, reported as one and not as both.
     */
    @Test
    fun `the first session of a run is reported as a connect, a later one only as a reconnect`() = runTest {
        var connects = 0
        val counting = object : RealtimeSink by sink {
            override fun onConnected() {
                connects++
            }
        }
        val client = RealtimeClient(api, server.transport, counting, clock = { currentTime }, random = noJitter, diag = Diag.Silent)
        backgroundScope.launch { client.run("ws-1") }
        runCurrent()
        assertEquals(1, connects)
        assertTrue(sink.reconnects.isEmpty())

        server.latest.drop()
        advanceTimeBy(1_001)

        assertEquals(1, connects)
        assertEquals(listOf(true), sink.reconnects)
    }

    /** Failed attempts first, then a socket: still the run's first session. */
    @Test
    fun `a first session after failed attempts is still a connect`() = runTest {
        var connects = 0
        val counting = object : RealtimeSink by sink {
            override fun onConnected() {
                connects++
            }
        }
        server.refuseOpen = IOException("offline")
        val client = RealtimeClient(api, server.transport, counting, clock = { currentTime }, random = noJitter, diag = Diag.Silent)
        backgroundScope.launch { client.run("ws-1") }
        runCurrent()
        assertEquals(0, connects)

        server.refuseOpen = null
        advanceTimeBy(1_001)

        assertEquals(1, connects)
        assertTrue(sink.reconnects.isEmpty())
    }

    @Test
    fun `a reconnect the server could not recover is reported as such`() = runTest {
        start()
        server.publish("ws:ws-1:inbox", server.eventData("conversation_updated", "c-1"))
        runCurrent()
        server.canRecover = false
        server.latest.drop()
        advanceTimeBy(1_001)

        assertEquals(listOf(false), sink.reconnects)
    }

    @Test
    fun `backoff grows with each failure and stops growing`() = runTest {
        server.refuseOpen = IOException("unreachable")
        start()
        val attempts = { api.connectIntents.size }
        assertEquals(1, attempts())

        // 1, 2, 4, 8, 15, 30, 30 seconds.
        var at = 0L
        for ((wait, expected) in listOf(1_000L to 2, 2_000L to 3, 4_000L to 4, 8_000L to 5, 15_000L to 6, 30_000L to 7, 30_000L to 8)) {
            at += wait
            advanceTimeBy(at - currentTime)
            assertEquals("not before ${at}ms", expected - 1, attempts())
            advanceTimeBy(1)
            assertEquals("at ${at}ms", expected, attempts())
        }
        assertEquals(RealtimeHealth.DEGRADED, sink.health.last())
    }

    @Test
    fun `the server's backoff multiplier stretches the waits`() = runTest {
        api.connectAnswer = api.connectAnswer.copy(policy = RealtimePolicy(reconnectBackoffMultiplier = 2.0))
        start()
        server.latest.drop()
        runCurrent()
        advanceTimeBy(1_999)
        assertEquals(1, server.sockets.size)
        advanceTimeBy(2)
        assertEquals(2, server.sockets.size)
    }

    @Test
    fun `the network coming back skips what is left of a backoff`() = runTest {
        server.refuseOpen = IOException("offline")
        val client = client()
        backgroundScope.launch { client.run("ws-1") }
        runCurrent()
        advanceTimeBy(1_001)
        advanceTimeBy(2_001)
        val before = api.connectIntents.size

        server.refuseOpen = null
        client.nudge()
        runCurrent()

        assertEquals(before + 1, api.connectIntents.size)
        assertEquals(RealtimeHealth.CONNECTED, sink.health.last())
    }

    @Test
    fun `tokens are rotated two minutes before they expire`() = runTest {
        api.connectAnswer = api.connectAnswer.copy(expiresAt = 30 * 60_000L)
        keepAlive()
        start()

        advanceTimeBy(28 * 60_000L - 1)
        assertEquals(1, server.sockets.size)
        advanceTimeBy(2)
        runCurrent()

        assertEquals(2, server.sockets.size)
        assertEquals(listOf("initial", "refresh"), api.connectIntents)
        assertTrue(server.sockets.first().closed)
    }

    @Test
    fun `a phone clock hours off does not rotate every ten seconds`() = runTest {
        // Expired an hour ago by this phone's clock.
        api.connectAnswer = api.connectAnswer.copy(expiresAt = -60 * 60_000L)
        keepAlive()
        start()
        advanceTimeBy(60_000)
        assertEquals(1, server.sockets.size)
    }

    @Test
    fun `a silent socket is taken for dead`() = runTest {
        start()
        advanceTimeBy(60_001)
        advanceTimeBy(1_001)
        assertEquals(2, server.sockets.size)
    }

    @Test
    fun `a server without realtime leaves the app polling and asks again later`() = runTest {
        api.connectAnswer = RealtimeConnect(vendor = "polling_builtin")
        start()

        assertTrue(server.sockets.isEmpty())
        assertEquals(RealtimeHealth.DEGRADED, sink.health.last())
        advanceTimeBy(300_001)
        assertEquals(2, api.connectIntents.size)
    }

    @Test
    fun `force_polling is obeyed`() = runTest {
        api.connectAnswer = api.connectAnswer.copy(policy = RealtimePolicy(forcePolling = true))
        start()
        assertTrue(server.sockets.isEmpty())
    }

    @Test
    fun `a revoked session ends realtime`() = runTest {
        api.failConnect = ApiError.Unauthorized
        val job = start()
        assertFalse(job.isActive)
        assertEquals(RealtimeHealth.IDLE, sink.health.last())
    }

    @Test
    fun `stopping closes the socket`() = runTest {
        val job = start()
        job.cancel()
        runCurrent()

        assertTrue(server.latest.closed)
        assertEquals(RealtimeHealth.IDLE, sink.health.last())
    }

    @Test
    fun `a terminal disconnect code waits at least thirty seconds`() = runTest {
        start()
        server.latest.push("""{"push":{"disconnect":{"code":3501,"reason":"bad request"}}}""")
        runCurrent()
        advanceTimeBy(29_000)
        assertEquals(1, server.sockets.size)
        advanceTimeBy(2_000)
        assertEquals(2, server.sockets.size)
    }
}

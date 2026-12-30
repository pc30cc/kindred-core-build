package com.platform.app.core.net

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.platform.app.BuildConfig
import com.platform.app.core.AppBrand
import com.platform.app.core.model.EmailDraft
import com.platform.app.core.model.SayNowVoice
import com.platform.app.core.storage.GeneratedConfig
import com.platform.app.core.storage.PlatformOrigin
import com.platform.app.core.storage.SecureStore
import io.ktor.client.engine.HttpClientEngineBase
import io.ktor.client.engine.HttpClientEngineConfig
import io.ktor.client.engine.callContext
import io.ktor.client.plugins.HttpTimeoutCapability
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpProtocolVersion
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import io.ktor.util.date.GMTDate
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.InternalAPI
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

/** What the client puts on the wire, and where it sends it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ApiClientTest {

    /** Answers from [answer] (null is a host that does not) and keeps every request. */
    @OptIn(InternalAPI::class)
    private class Wire(private val answer: (HttpRequestData) -> String?) : HttpClientEngineBase("wire") {
        val sent = mutableListOf<HttpRequestData>()
        override val config = HttpClientEngineConfig()
        override val supportedCapabilities = setOf(HttpTimeoutCapability)
        override suspend fun execute(data: HttpRequestData): HttpResponseData {
            sent += data
            val body = answer(data) ?: throw IOException("no answer from ${data.url.host}")
            return HttpResponseData(
                HttpStatusCode.OK,
                GMTDate(),
                headersOf(HttpHeaders.ContentType, ContentType.Application.Json.toString()),
                HttpProtocolVersion.HTTP_1_1,
                ByteReadChannel(body),
                callContext(),
            )
        }
    }

    private val store = SecureStore(ApplicationProvider.getApplicationContext<Context>())
    private val origins = PlatformOrigin(store)

    private val builtIn = GeneratedConfig.API_BASE_URL
    /** An address either brand may move to. */
    private val named = "https://api2.${AppBrand.RESPOK_DOMAIN}"

    // DataStore outlives a test: the address of one must not serve the next.
    @Before fun setUp() = runBlocking { origins.forget() }
    @After fun tearDown() = runBlocking { origins.forget() }

    private fun client(wire: Wire) = ApiClient(store, origins, wire)
    private fun HttpRequestData.at() = "${url.protocol.name}://${url.host}"
    private fun HttpRequestData.json() = (body as TextContent).text

    // MARK: - Where the platform lives

    private fun platform(vararg dead: String) = Wire { request ->
        if (request.at() in dead) null else """{"apiBaseUrl":"$named"}"""
    }

    /** The host the next ordinary request goes to. */
    private fun ApiClient.goesTo(wire: Wire): String = runBlocking {
        runCatching { revokeSession("s-1") }
        wire.sent.last().at()
    }

    @Test
    fun `the client moves to the address the platform names`() = runBlocking {
        val wire = platform()
        val api = client(wire)
        api.refreshOrigin()

        assertEquals(named, api.goesTo(wire))
        assertEquals(named, origins.current())
    }

    /**
     * The address the platform moved to has gone dark and the platform still
     * names it. The app falls back to the built-in one and stays there: the
     * answer it has just had from it is no reason to leave it again.
     */
    @Test
    fun `it stays on the built-in address while the named one is dark`() = runBlocking {
        origins.remember(named)
        val wire = platform(named)
        val api = client(wire)
        api.refreshOrigin()

        assertEquals(builtIn, api.goesTo(wire))
        assertFalse(origins.isStored())
        assertEquals("the dark address is asked once", 1, wire.sent.count { it.at() == named })
    }

    /** The launch after that one, or a fresh install: nothing is stored, and it is no different. */
    @Test
    fun `a dark address is not taken up at the next launch either`() = runBlocking {
        val wire = platform(named)
        val api = client(wire)
        api.refreshOrigin()

        assertEquals(builtIn, api.goesTo(wire))
        assertFalse(origins.isStored())
    }

    /** A phone without signal keeps what it has. */
    @Test
    fun `nothing is forgotten when nobody answers`() = runBlocking {
        origins.remember(named)
        val wire = Wire { null }
        client(wire).refreshOrigin()

        assertEquals(named, origins.current())
    }

    // MARK: - What a request says

    /**
     * The server stores this with the session and the list of signed-in
     * devices names the row by it (`parseUserAgent`, server/routes/account.ts).
     */
    @Test
    fun `every request names the app and the system`() = runBlocking {
        val wire = Wire { "{}" }
        client(wire).revokeSession("s-1")

        assertEquals(
            "${AppBrand.name}/${BuildConfig.VERSION_CODE} (Android 14)",
            wire.sent.single().headers[HttpHeaders.UserAgent],
        )
    }

    /** OkHttp refuses a whole request for one such character. */
    @Test
    fun `the app's name holds only what a header may carry`() {
        val agent = appUserAgent("۱۵ — é\n")
        assertTrue(agent, agent.all { it in ' '..'~' })
        assertTrue(agent, agent.startsWith("${AppBrand.name}/"))
        assertTrue(appUserAgent(null).endsWith("(Android)"))
    }

    @Test
    fun `signing the others out names the phone to keep`() = runBlocking {
        val wire = Wire { """{"success":true,"revoked":2}""" }
        val api = client(wire)
        assertEquals(2, api.revokeOtherSessions("android-1"))
        api.revokeOtherSessions(null)

        val (named, unnamed) = wire.sent.map { it.url.parameters }
        assertEquals("1", named["all"])
        assertEquals("android-1", named["keep_device"])
        assertEquals("1", unnamed["all"])
        assertNull(unnamed["keep_device"])
    }

    @Test
    fun `deleting the account sends the password in the body`() = runBlocking {
        val wire = Wire { """{"deleted":true}""" }
        assertEquals(AccountDeletion.Deleted, client(wire).deleteAccount("secret-1"))
        val sent = wire.sent.single()
        assertEquals("DELETE", sent.method.value)
        assertEquals("/api/account", sent.url.encodedPath)
        assertTrue("\"password\":\"secret-1\"" in sent.json())
    }

    @Test
    fun `a mail carries its id`() = runBlocking {
        val wire = Wire { "{}" }
        client(wire).sendEmailDraft(
            "ws-1",
            EmailDraft(threadId = null, to = listOf("a@x.com"), subject = "Hi", body = "Hello", requestId = "mail-0001"),
        )
        val body = wire.sent.single().json()
        assertTrue(body, "\"client_request_id\":\"mail-0001\"" in body)
    }

    @Test
    fun `a message to a colleague carries its id`() = runBlocking {
        val wire = Wire { "{}" }
        client(wire).sendTeamMessage("ws-1", "u-2", "Hi", "message-0001")
        val body = wire.sent.single().json()
        assertTrue(body, "\"client_message_id\":\"message-0001\"" in body)
    }

    /**
     * The server writes the message with a model before it answers, 40
     * seconds and more: the 20 of an ordinary request, or a minute's
     * silence, would call a delivered message failed.
     */
    @Test
    fun `a dictation carries its id and waits for the model`() = runBlocking {
        val wire = Wire { "{}" }
        client(wire).aiSayNow("c-1", "We ship on Monday", SayNowVoice.SPECIALIST, "dictation-1")
        val request = wire.sent.single()
        val body = request.json()
        assertTrue(body, "\"client_message_id\":\"dictation-1\"" in body)
        val limits = request.getCapabilityOrNull(HttpTimeoutCapability)!!
        assertEquals(90_000L, limits.requestTimeoutMillis)
        assertEquals(90_000L, limits.socketTimeoutMillis)
        // A host that cannot be reached is still said soon.
        assertEquals(20_000L, limits.connectTimeoutMillis)
    }
}

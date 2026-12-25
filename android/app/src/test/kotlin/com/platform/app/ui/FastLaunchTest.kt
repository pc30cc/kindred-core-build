package com.platform.app.ui

import android.content.Context
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import com.platform.app.core.model.Account
import com.platform.app.core.model.AccountProfile
import com.platform.app.core.model.CallChannel
import com.platform.app.core.model.User
import com.platform.app.core.model.Workspace
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.core.push.IncomingCallLink
import com.platform.app.core.push.PushPayload
import com.platform.app.core.storage.Preferences
import com.platform.app.core.storage.SecureStore
import com.platform.app.core.storage.SessionCache
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A launch does not wait on the network before showing something.
 *
 * Waiting on the platform's address, then the account, each allowed the
 * client's full 20 seconds, would hold the loader for up to forty seconds on
 * a connection that hangs rather than fails — in front of a cached inbox (or
 * the sign-in screen) that is there all along. The server that never answers
 * here is that connection.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FastLaunchTest {

    private val dispatcher = StandardTestDispatcher()

    private val store: SecureStore
        get() = SecureStore(ApplicationProvider.getApplicationContext<Context>())

    private val remembered = User(id = "operator-1", email = "sara@example.org", fullName = "Sara")

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        // DataStore outlives a test: a sign-out another test left pending
        // would run its clean-up in the middle of these.
        runBlocking { store.remove(stringPreferencesKey("session.pendingSignOut")) }
    }

    @After fun tearDown() = Dispatchers.resetMain()

    private fun remember(user: User?): SessionCache {
        val cache = SessionCache(store)
        runBlocking { if (user != null) cache.save(user) else cache.clear() }
        return cache
    }

    /**
     * Its saves reach DataStore on threads this scheduler does not see: let
     * them finish, then end everything it still has running.
     */
    private fun AppState.settle() {
        val jobs = viewModelScope.coroutineContext[Job]!!
        repeat(40) {
            dispatcher.scheduler.runCurrent()
            Thread.sleep(5)
        }
        jobs.cancel()
        while (!jobs.isCompleted) {
            dispatcher.scheduler.runCurrent()
            Thread.sleep(5)
        }
    }

    /** Signed in, with the account read answering whenever [account] completes. */
    private class SlowServerApi(
        private val account: CompletableDeferred<Result<User>> = CompletableDeferred(),
        private val real: SampleApi = SampleApi(),
    ) : ServerApi by real {
        override suspend fun hasToken(): Boolean = true
        override suspend fun refreshOrigin() = Unit
        override suspend fun currentUser(): User = account.await().getOrThrow()
        fun answer(result: Result<User>) = account.complete(result)

        // The profile read that follows a workspace would rename the operator
        // to the sample's own name; only the session's answer may, here.
        override suspend fun account(): Account = throw ApiError.Transport()
    }

    /** Signed out, on a connection where the platform's address never arrives. */
    private class NoAddressApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        override suspend fun hasToken(): Boolean = false
        override suspend fun refreshOrigin() = awaitCancellation()
    }

    @Test
    fun `a remembered operator opens on their cache without waiting for the server`() = runTest(dispatcher) {
        val app = AppState(SlowServerApi(), remember(remembered), Preferences(store))

        val opened = app.session.first { it !is Session.Restoring }

        assertEquals(Session.SignedIn(remembered), opened)
    }

    @Test
    fun `a session the server has ended closes the moment it says so`() = runTest(dispatcher) {
        val api = SlowServerApi()
        val cache = remember(remembered)
        val app = AppState(api, cache, Preferences(store))
        app.session.first { it is Session.SignedIn }

        api.answer(Result.failure(ApiError.Unauthorized))
        app.session.first { it is Session.SignedOut }

        assertNull("the operator was still remembered", cache.read())
    }

    @Test
    fun `offline, the remembered operator stays with their cache`() = runTest(dispatcher) {
        val api = SlowServerApi()
        val app = AppState(api, remember(remembered), Preferences(store))
        app.session.first { it is Session.SignedIn }

        api.answer(Result.failure(ApiError.Transport()))
        testScheduler.advanceUntilIdle()

        assertEquals(Session.SignedIn(remembered), app.session.value)
    }

    /** No request gets an answer, as on a phone with no network, while [offline]. */
    private class OfflineApi(private val real: SampleApi = SampleApi()) : ServerApi by real {
        var offline = false
        var list: List<Workspace>? = null
        override suspend fun hasToken(): Boolean = true
        override suspend fun refreshOrigin() = Unit
        override suspend fun currentUser(): User = real.currentUser().ifOnline()
        override suspend fun workspaces(): List<Workspace> = (list ?: real.workspaces()).ifOnline()
        override suspend fun account(): Account = Account(
            id = "operator-1",
            email = "sara@example.org",
            profile = AccountProfile(id = "operator-1", avatarUrl = "https://files.example/sara.jpg"),
        ).ifOnline()
        private fun <T> T.ifOnline(): T = if (offline) throw ApiError.Transport() else this
    }

    @Test
    fun `offline, the remembered operator stands in their workspace at once`() = runTest(dispatcher) {
        val api = OfflineApi()
        val user = SampleApi().currentUser()
        val first = AppState(api, remember(user), Preferences(store))
        val list = first.workspaces.first { it.isNotEmpty() }
        first.selectWorkspace(list.last())
        first.settle()

        api.offline = true
        val app = AppState(api, SessionCache(store), Preferences(store))

        assertEquals(list.last(), app.selectedWorkspace.first { it != null })
        assertEquals(list, app.workspaces.value)
        app.settle()
    }

    private val message = PushPayload(type = "new_message", workspaceId = "ws-3", conversationId = "c-1", messageId = "m-1")
    private val third = Workspace(id = "ws-3", name = "Third", slug = "third")

    /** An app opened on the list a first one, online, left on the phone. */
    private suspend fun openedOnKeptList(api: OfflineApi, hooks: SessionHooks = SessionHooks.None): AppState {
        val first = AppState(api, remember(SampleApi().currentUser()), Preferences(store))
        first.workspaces.first { it.isNotEmpty() }
        first.settle()
        api.offline = true
        return AppState(api, SessionCache(store), Preferences(store), hooks).also { app -> app.selectedWorkspace.first { it != null } }
    }

    @Test
    fun `the server's list replaces the one kept, and a tap for a new workspace waits for it`() = runTest(dispatcher) {
        val api = OfflineApi()
        val app = openedOnKeptList(api)
        app.openFromNotification(message)
        assertNull("followed before the server had said", app.resolvePendingLink())
        assertEquals(message, app.pendingLink.value)

        api.list = listOf(third)
        api.offline = false
        app.retryIfIncomplete()
        assertEquals(third, app.selectedWorkspace.first { it?.id == "ws-3" })
        assertEquals(message, app.resolvePendingLink())
        app.settle()
    }

    @Test
    fun `a tap for a workspace the server does not list is dropped`() = runTest(dispatcher) {
        val api = OfflineApi()
        val app = openedOnKeptList(api)
        app.openFromNotification(message)
        api.offline = false

        assertNull(app.pendingLink.first { it == null })
        app.settle()
    }

    @Test
    fun `on the kept list with no network, a ring's tap does not wait, a message's does`() = runTest(dispatcher) {
        val app = openedOnKeptList(OfflineApi())
        app.openFromNotification(message)
        app.openIncomingCall(IncomingCallLink("call-1", "ws-3", CallChannel.AUDIO, "Sara", answer = true, colleagueId = "u-2"))

        assertNull(app.resolvePendingCall())
        assertNull("it would hold the app over the lock screen", app.pendingCall.first { it == null })
        assertEquals(message, app.pendingLink.value)
        app.settle()
    }

    /** An app that has read the server's list, on a clock the test moves. */
    private suspend fun openedOnServerList(api: OfflineApi): AppState {
        val app = AppState(api, remember(SampleApi().currentUser()), Preferences(store), nanoTime = { nanos })
        app.avatarUrl.first { it != null }
        return app
    }

    private var nanos = 0L

    @Test
    fun `a tap for a workspace joined since the list was read opens there`() = runTest(dispatcher) {
        val api = OfflineApi()
        val app = openedOnServerList(api)
        api.list = SampleApi().workspaces() + third

        app.openFromNotification(message)
        assertNull("followed before the list was read again", app.resolvePendingLink())
        app.workspaces.first { list -> list.any { it.id == "ws-3" } }
        assertEquals(message, app.resolvePendingLink())
        assertEquals(third, app.selectedWorkspace.value)

        val ring = IncomingCallLink("call-1", "ws-4", CallChannel.AUDIO, "Sara", answer = true, colleagueId = "u-2")
        api.list = SampleApi().workspaces() + third.copy(id = "ws-4")
        app.openIncomingCall(ring)
        assertNull(app.resolvePendingCall())
        app.workspaces.first { list -> list.any { it.id == "ws-4" } }
        assertEquals(ring, app.resolvePendingCall())
        app.settle()
    }

    @Test
    fun `a tap for a workspace still not listed, or that cannot be asked about, is dropped`() = runTest(dispatcher) {
        val api = OfflineApi()
        val app = openedOnServerList(api)
        val before = app.selectedWorkspace.value

        app.openFromNotification(message)
        assertNull(app.resolvePendingLink())
        assertNull(app.pendingLink.first { it == null })

        api.offline = true
        app.openIncomingCall(IncomingCallLink("call-1", "ws-3", CallChannel.AUDIO, "Sara", answer = true, colleagueId = "u-2"))
        assertNull(app.resolvePendingCall())
        assertNull("it would hold the app over the lock screen", app.pendingCall.first { it == null })
        assertEquals(before, app.selectedWorkspace.value)
        app.settle()
    }

    @Test
    fun `back in the foreground, a list over five minutes old is read again`() = runTest(dispatcher) {
        val api = OfflineApi()
        val app = openedOnServerList(api)
        val before = app.workspaces.value
        api.list = listOf(third)

        nanos += 4 * 60 * 1_000_000_000L
        app.onForeground()
        repeat(20) { testScheduler.runCurrent(); Thread.sleep(5) }
        assertEquals("read again too soon", before, app.workspaces.value)

        nanos += 2 * 60 * 1_000_000_000L
        app.onForeground()
        // The one left meanwhile is left here too.
        assertEquals(third, app.selectedWorkspace.first { it?.id == "ws-3" })
        assertEquals(listOf(third), app.workspaces.value)
        app.settle()
    }

    @Test
    fun `an operator the server lists no workspace for leaves the one kept`() = runTest(dispatcher) {
        val api = OfflineApi()
        val told = mutableListOf<String?>()
        val app = openedOnKeptList(
            api,
            object : SessionHooks {
                override fun workspaceSelected(user: User, workspace: Workspace, all: List<Workspace>) { told += workspace.id }
                override fun workspaceLeft() { told += null }
            },
        )
        assertEquals(1, told.size)
        api.list = emptyList()
        api.offline = false

        assertNull(app.selectedWorkspace.first { it == null })
        app.settle()
        assertEquals("the socket and the sync hear of it too", listOf(null), told.drop(1))
        assertTrue(Preferences(store).workspaces("u-1").isEmpty())
    }

    @Test
    fun `the list kept is one account's, and goes with its session`() = runTest(dispatcher) {
        val api = OfflineApi()
        val app = openedOnKeptList(api)
        val account = SampleApi().currentUser().id
        assertTrue(Preferences(store).workspaces(account).isNotEmpty())
        assertTrue(Preferences(store).workspaces("somebody-else").isEmpty())

        app.logOut()
        app.session.first { it is Session.SignedOut }
        app.settle()
        assertTrue(Preferences(store).workspaces(account).isEmpty())
    }

    @Test
    fun `the operator's own photo reaches the messages they send`() = runTest(dispatcher) {
        val photos = mutableListOf<String?>()
        val hooks = object : SessionHooks {
            override fun avatarChanged(url: String?) { photos += url }
        }
        val app = AppState(OfflineApi(), remember(SampleApi().currentUser()), Preferences(store), hooks)
        app.avatarUrl.first { it != null }
        assertEquals("https://files.example/sara.jpg", photos.last())

        app.avatarChanged(null)
        assertNull(photos.last())
        app.settle()
    }

    @Test
    fun `a name changed on the web reaches the header once the server answers`() = runTest(dispatcher) {
        val api = SlowServerApi()
        val app = AppState(api, remember(remembered), Preferences(store))
        app.session.first { it is Session.SignedIn }

        val renamed = remembered.copy(fullName = "Sara Rahimi")
        api.answer(Result.success(renamed))

        assertEquals(Session.SignedIn(renamed), app.session.first { it == Session.SignedIn(renamed) })
    }

    @Test
    fun `an answer that arrives after a sign-out does not sign anyone back in`() = runTest(dispatcher) {
        val api = SlowServerApi()
        val app = AppState(api, remember(remembered), Preferences(store))
        app.session.first { it is Session.SignedIn }

        app.logOut()
        app.session.first { it is Session.SignedOut }
        api.answer(Result.success(remembered))
        testScheduler.advanceUntilIdle()

        assertEquals(Session.SignedOut, app.session.value)
    }

    @Test
    fun `signed out, the sign-in screen does not wait for the platform's address`() = runTest(dispatcher) {
        val app = AppState(NoAddressApi(), remember(null), Preferences(store))

        val opened = app.session.first { it !is Session.Restoring }

        assertTrue(opened is Session.SignedOut)
    }
}

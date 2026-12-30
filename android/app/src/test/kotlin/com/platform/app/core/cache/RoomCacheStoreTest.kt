package com.platform.app.core.cache

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import com.platform.app.core.Diag
import java.io.File
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The same contract, on Room: the SQL answers what the in-memory store
 * answers — orders, isolation, transactions and all.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RoomCacheStoreTest : CacheStoreContract() {
    private val context: Context = ApplicationProvider.getApplicationContext()

    override fun store(): CacheStore =
        RoomCacheStore(context, CacheDatabaseHolder(context, name = null, log = Diag.Silent), Diag.Silent)
}

/**
 * A cache that cannot be opened is rebuilt, never a crash at launch — and
 * only the cache: nothing here touches DataStore or the session.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CacheDatabaseRecoveryTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val name = "recovery-test.db"
    private val scope = CacheScope("user-a", "ws-1")

    @After
    fun tearDown() {
        context.deleteDatabase(name)
    }

    private fun holder() = CacheDatabaseHolder(context, name, Diag.Silent)

    private suspend fun write(holder: CacheDatabaseHolder) {
        RoomCacheStore(context, holder, Diag.Silent).writeConversations(
            scope,
            listOf(com.platform.app.core.model.Conversation(id = "c-1", workspaceId = "ws-1")),
            now = 1,
        )
    }

    private suspend fun read(holder: CacheDatabaseHolder) =
        RoomCacheStore(context, holder, Diag.Silent).conversation(scope, "c-1")

    @Test
    fun `an ordinary reopen keeps the rows`() = runBlocking {
        val first = holder()
        write(first)
        first.get().close()

        assertEquals("c-1", read(holder())?.id)
    }

    @Test
    fun `a file that is not a database is replaced by an empty one`() = runBlocking {
        val path = context.getDatabasePath(name)
        path.parentFile?.mkdirs()
        path.writeText("this is not SQLite at all, and never was")

        val holder = holder()
        assertNull(read(holder))
        write(holder)
        assertEquals("c-1", read(holder)?.id)
        assertFalse(holder.isVolatile)
    }

    @Test
    fun `a schema that drifted at the same version is rebuilt`() = runBlocking {
        val path = context.getDatabasePath(name)
        path.parentFile?.mkdirs()
        SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
            db.execSQL("CREATE TABLE conversations (something_else TEXT)")
            db.execSQL("CREATE TABLE room_master_table (id INTEGER PRIMARY KEY, identity_hash TEXT)")
            db.execSQL("INSERT INTO room_master_table (id, identity_hash) VALUES (42, 'not-this-schema')")
            db.version = CacheDatabase.VERSION
        }

        val holder = holder()
        write(holder)
        assertEquals("c-1", read(holder)?.id)
    }

    @Test
    fun `a database from a newer build is rebuilt, not refused`() = runBlocking {
        val path = context.getDatabasePath(name)
        path.parentFile?.mkdirs()
        SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
            db.execSQL("CREATE TABLE future (x TEXT)")
            db.version = CacheDatabase.VERSION + 7
        }

        val holder = holder()
        write(holder)
        assertEquals("c-1", read(holder)?.id)
    }

    @Test
    fun `a reset mid-session hands every reader a fresh database`() = runBlocking {
        val holder = holder()
        val store = RoomCacheStore(context, holder, Diag.Silent)
        write(holder)
        val before = holder.generation.value

        holder.reset("test")

        assertTrue(holder.generation.value > before)
        assertNull(store.conversation(scope, "c-1"))
        assertTrue(store.observeList(scope, "open").first().isEmpty())
    }

    @Test
    fun `every migration there is, is registered`() {
        assertEquals(
            (1 until CacheDatabase.VERSION).map { it to it + 1 },
            CacheDatabase.MIGRATIONS.map { it.startVersion to it.endVersion },
        )
    }

    /** From version 1, as the committed schema describes it: the outbox stays, and every list is read again. */
    @Test
    fun `an update keeps what has not been sent`() = runBlocking {
        val schema = Json.parseToJsonElement(
            File("schemas/com.platform.app.core.cache.CacheDatabase/1.json").readText(),
        ).jsonObject.getValue("database").jsonObject
        val path = context.getDatabasePath(name)
        path.parentFile?.mkdirs()
        SQLiteDatabase.openOrCreateDatabase(path, null).use { db ->
            for (entity in schema.getValue("entities").jsonArray.map { it.jsonObject }) {
                val table = entity.getValue("tableName").jsonPrimitive.content
                val indices = entity["indices"]?.jsonArray.orEmpty().map { it.jsonObject }
                (listOf(entity) + indices).forEach {
                    db.execSQL(it.getValue("createSql").jsonPrimitive.content.replace("\${TABLE_NAME}", table))
                }
            }
            schema.getValue("setupQueries").jsonArray.forEach { db.execSQL(it.jsonPrimitive.content) }
            db.execSQL("INSERT INTO conversations (account_id, workspace_id, conversation_id, status, cached_at) VALUES ('user-a', 'ws-1', 'c-1', 'open', 1)")
            db.execSQL(
                "INSERT INTO messages (account_id, local_id, workspace_id, conversation_id, sender_type, body, send_state, sort_at, cached_at) " +
                    "VALUES ('user-a', 'l-1', 'ws-1', 'c-1', 'agent', 'not sent yet', 1, 1, 1)",
            )
            db.execSQL("INSERT INTO sync_state (account_id, workspace_id, sync_key, etag, updated_at) VALUES ('user-a', 'ws-1', 'k', 'W/1', 1)")
            db.version = 1
        }

        val holder = holder()
        val row = read(holder)
        assertEquals("c-1", row?.id)
        assertEquals(false, row?.isVisitorBlocked)
        val db = holder.get().openHelper.readableDatabase
        db.query("SELECT body FROM messages").use { assertTrue(it.moveToFirst()); assertEquals("not sent yet", it.getString(0)) }
        db.query("SELECT etag FROM sync_state").use { assertTrue(it.moveToFirst()); assertTrue(it.isNull(0)) }
    }
}

package com.platform.app.core.sync

import com.platform.app.core.cache.CacheScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import java.util.UUID

/**
 * A file that did not reach the server, whole. A photo can be picked again;
 * a recorded voice note exists nowhere else.
 */
class UnsentFile(val bytes: ByteArray, val fileName: String, val mimeType: String) {
    /**
     * The server's id for it, once it has the bytes: a second try then sends
     * the message alone. The main thread's.
     */
    var attachmentId: String? = null

    /** Names its message to a colleague, the same on every try. A visitor's gets its own in the outbox. */
    val clientMessageId: String = newMessageId()
}

/** Words that did not reach a colleague, why, and the id they went under: sent again unchanged, it is one message. */
class UnsentText(val body: String, val error: Throwable, val clientMessageId: String)

/** The name of one message, for the server to know a repeat of it by. */
fun newMessageId(): String = UUID.randomUUID().toString()

/**
 * What could not be sent, kept until the operator sends it again or throws it
 * away: a file of either kind of thread, and a team message.
 *
 * App-wide, because the send outlives the screen: it can fail after the
 * operator has left the thread, and the next opening of that thread is then
 * where it is said. In memory only, for the life of the session. A visitor
 * chat's words are not here: they have the outbox.
 */
class UnsentStore {

    private val _files = MutableStateFlow<Map<String, List<UnsentFile>>>(emptyMap())

    /** By thread ([chat], [team]), the oldest first. */
    val files: StateFlow<Map<String, List<UnsentFile>>> = _files.asStateFlow()

    private val _texts = MutableStateFlow<Map<String, UnsentText>>(emptyMap())
    val texts: StateFlow<Map<String, UnsentText>> = _texts.asStateFlow()

    /**
     * Which session this is, for a send to note as it starts: one that ends
     * after a sign-out has nobody left to tell, and must not be kept for (or
     * sent as) whoever signs in next.
     */
    @Volatile
    var session: Int = 0
        private set

    fun keep(session: Int, thread: String, file: UnsentFile) {
        if (session != this.session) return
        _files.update { all -> all + (thread to all[thread].orEmpty() + file) }
    }

    /** Takes [file] out, to send or to throw away. False when it is no longer here. */
    fun take(thread: String, file: UnsentFile): Boolean {
        val held = _files.value[thread].orEmpty()
        if (held.none { it === file }) return false
        val rest = held.filterNot { it === file }
        _files.update { all -> if (rest.isEmpty()) all - thread else all + (thread to rest) }
        return true
    }

    /** Two messages that both failed are both kept, in the order they were written. */
    fun keep(session: Int, thread: String, text: UnsentText) {
        if (session != this.session) return
        _texts.update { all ->
            val before = all[thread]?.body
            all + (thread to if (before == null) text else UnsentText("$before\n${text.body}", text.error, newMessageId()))
        }
    }

    fun takeText(thread: String): UnsentText? {
        val text = _texts.value[thread] ?: return null
        _texts.update { it - thread }
        return text
    }

    /** The session ended. */
    fun clear() {
        session++
        _files.value = emptyMap()
        _texts.value = emptyMap()
    }

    companion object {
        /** A visitor's conversation. */
        fun chat(scope: CacheScope, conversationId: String) = "chat/${scope.accountId}/${scope.workspaceId}/$conversationId"

        /** The thread with one colleague. */
        fun team(workspaceId: String, peerId: String) = "team/$workspaceId/$peerId"
    }
}

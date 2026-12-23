package com.platform.app.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * A saved reply the operator can drop into the composer.
 *
 * The console calls these canned responses and the mobile web calls them
 * shortcuts; they are the same rows, in `canned_responses`, shared by everyone
 * in the workspace rather than owned per operator. Anyone can use any of them;
 * only the author and the workspace's owners and admins can change one, which
 * is why this app offers no editor — a phone is where you reach for a reply,
 * not where you curate the list.
 */
@Serializable
data class CannedResponse(
    val id: String,
    val shortcut: String,
    val title: String,
    /**
     * Stored raw, with its `{{placeholders}}` unexpanded. [CannedText]
     * resolves them at the moment of insertion, against this conversation.
     */
    val body: String,
    val locale: String,
    @SerialName("usage_count") val usageCount: Int? = null,
)

@Serializable
data class CannedResponsesResponse(val items: List<CannedResponse> = emptyList())

/**
 * Fills in a canned response's placeholders.
 *
 * The six names and the rules are the web's, from
 * `src/components/canned-responses/interpolation.ts`:
 *
 * - `{{contact.name|default:"there"}}` takes its default when the name is not
 *   known, which for a visitor is the ordinary case;
 * - without a default the placeholder is left out with the space it stood in:
 *   "Hi {{contact.name}}, thanks" reads "Hi, thanks";
 * - an unknown name (a typo such as `{{contact.nmae}}`) stays as written, so
 *   the operator sees it, and the chat does not send a message that still
 *   holds one ([unresolved]).
 */
object CannedText {

    data class Context(
        val contactName: String? = null,
        val contactEmail: String? = null,
        val workspaceName: String? = null,
        val agentName: String? = null,
        val agentEmail: String? = null,
    ) {
        /** The first word of the agent's name, the same way the web splits it. */
        val agentFirstName: String?
            get() = agentName?.trim()?.split(' ')?.firstOrNull()?.takeIf { it.isNotEmpty() }

        fun value(name: String): String? {
            val resolved = when (name) {
                // Older anonymous contacts carry the literal "Visitor" as a name
                // (the server's ANON_CONTACT_NAME): no name, as on the web.
                "contact.name" -> contactName?.takeUnless { it.trim().equals("visitor", ignoreCase = true) }
                "contact.email" -> contactEmail
                "workspace.name" -> workspaceName
                "agent.name" -> agentName
                "agent.first_name" -> agentFirstName
                "agent.email" -> agentEmail
                else -> return null
            }
            return resolved?.trim()?.takeIf { it.isNotEmpty() }
        }
    }

    /** The names that can be filled in, `CANNED_VARIABLES` on the web. */
    private val NAMES = setOf(
        "contact.name", "contact.email", "workspace.name",
        "agent.name", "agent.first_name", "agent.email",
    )

    /**
     * The web's `VAR_RE`: a dotted name in any case, then an optional
     * `| default: "…"` (or `fallback`, or single quotes). Group 1 is the
     * name, 2 and 3 the default.
     */
    private val PATTERN = Regex(
        """\{\{\s*([a-z_]+\.[a-z_]+)\s*(?:\|\s*(?:default|fallback)\s*:\s*(?:"([^"]*)"|'([^']*)')\s*)?\}\}""",
        RegexOption.IGNORE_CASE,
    )

    /** The web's `ANY_PLACEHOLDER_RE`: anything in our three namespaces, whether or not it can be filled. */
    private val ANY_PATTERN = Regex(
        """\{\{\s*(?:contact|workspace|agent)\.[^}]*\}\}""",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Stands for a placeholder that was left out while the text around it is
     * tidied. No saved reply can hold one: Postgres text has no NUL.
     */
    private const val GAP = "\u0000"

    /**
     * The web's `closeGaps`, in its order: before a comma or a full stop (the
     * Persian ones too), between two words, at a line's start, at its end.
     */
    private val GAP_RULES = listOf(
        Regex("""[ \t]*\x00+[ \t]*(?=[,.!?;:\u060C\u061B\u061F)\]])""") to "",
        Regex("""[ \t]+\x00+[ \t]+""") to " ",
        Regex("""^[ \t]*\x00+[ \t]*""", RegexOption.MULTILINE) to "",
        Regex("""[ \t]*\x00+[ \t]*$""", RegexOption.MULTILINE) to "",
    )

    fun interpolate(body: String, context: Context): String {
        val filled = PATTERN.replace(body) { match ->
            val name = match.groupValues[1].lowercase()
            if (name !in NAMES) return@replace match.value
            context.value(name)
                ?: (match.groupValues[2] + match.groupValues[3]).takeIf { it.isNotBlank() }
                ?: GAP
        }
        if (GAP !in filled) return filled
        return GAP_RULES.fold(filled) { text, (pattern, by) -> pattern.replace(text, by) }.replace(GAP, "")
    }

    /**
     * The placeholders still in an outgoing message: a typo, an unknown name,
     * or one typed by hand. Empty when it can go as it is.
     */
    fun unresolved(text: String): List<String> =
        ANY_PATTERN.findAll(text).map { it.value }.distinct().toList()
}

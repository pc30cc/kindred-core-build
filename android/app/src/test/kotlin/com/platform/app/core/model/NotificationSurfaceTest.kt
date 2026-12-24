package com.platform.app.core.model

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The phone has to say which surface it is.
 *
 * Preferences are stored per surface. `server/routes/notifications.ts` reads
 * `platform` from the query on a GET and from the body on a PATCH, and when a
 * request does not say, it answers 'web' — deliberately, because a console
 * tab older than that column, still open somewhere, asks without it.
 *
 * So silence is not a default here, it is the wrong row: a phone that omits
 * `platform` reads and writes the browser's settings, and the server answers
 * `"platform":"web"`. These assertions keep the field on every request.
 */
class NotificationSurfaceTest {

    private val json = Json { encodeDefaults = false }

    @Test
    fun thisAppCallsItselfMobile() {
        assertEquals("mobile", NotificationPrefs.SURFACE)
    }

    /**
     * `encodeDefaults = false` is what keeps a PATCH down to the one field that
     * changed, and it would drop the surface along with everything else. The
     * `@EncodeDefault(ALWAYS)` on that field is the exception, so this asserts
     * the exception still holds.
     */
    @Test
    fun everyUpdateCarriesTheSurfaceEvenThoughNothingSetsIt() {
        val body = json.encodeToString(
            NotificationPrefsUpdate.serializer(),
            NotificationPrefsUpdate(pushScope = "none"),
        )

        assertEquals("""{"platform":"mobile","push_scope":"none"}""", body)
    }

    /** The three event switches, by the names `server/routes/notifications.ts` reads and answers with. */
    @Test
    fun theEventSwitchesTravelUnderTheServersNames() {
        val prefs = json.decodeFromString(
            NotificationPrefs.serializer(),
            """{"push_team_chat":false,"push_assignments":true,"push_email":false}""",
        )
        assertEquals(NotificationPrefs(pushTeamChat = false, pushAssignments = true, pushEmail = false), prefs)
        assertEquals(
            """{"platform":"mobile","push_team_chat":true,"push_assignments":false,"push_email":true}""",
            json.encodeToString(
                NotificationPrefsUpdate.serializer(),
                NotificationPrefsUpdate(pushTeamChat = true, pushAssignments = false, pushEmail = true),
            ),
        )
    }

    /** An empty update still names the surface, and still carries nothing else. */
    @Test
    fun theSurfaceIsTheOnlyThingAnEmptyUpdateSends() {
        val body = json.encodeToString(
            NotificationPrefsUpdate.serializer(),
            NotificationPrefsUpdate(),
        )

        assertEquals("""{"platform":"mobile"}""", body)
    }

    /**
     * The point of the field is that it does not crowd out the PATCH's real
     * job: one preference in, one preference on the wire.
     */
    @Test
    fun oneChangedPreferenceIsStillTheOnlyPreferenceSent() {
        val body = json.encodeToString(
            NotificationPrefsUpdate.serializer(),
            NotificationPrefsUpdate(disableAll = true),
        )

        assertTrue(body, body.contains(""""disable_all":true"""))
        // Anything else would overwrite a value this screen never touched.
        assertEquals(2, body.split(",").size)
    }
}

package com.platform.app.core.model

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Who a conversation can be handed to, as the server decides it
 * (`checkAssignmentTarget` in server/services/conversationAssignment.ts). The
 * iPhone, Mac and Windows apps have the same cases.
 */
class WorkspaceMemberTest {

    private val members = Json { ignoreUnknownKeys = true }.decodeFromString<List<WorkspaceMember>>(
        """
        [{"id":"1","user_id":"owner","role":"owner","seat_locked":false},
         {"id":"2","user_id":"agent","role":"agent","seat_locked":false},
         {"id":"3","user_id":"lead","role":"team_lead"},
         {"id":"4","user_id":"support","role":"support_agent"},
         {"id":"5","user_id":"sales","role":"sales_agent"},
         {"id":"6","user_id":"admin","role":"admin"},
         {"id":"7","user_id":"billing","role":"billing"},
         {"id":"8","user_id":"viewer","role":"viewer"},
         {"id":"9","user_id":"paused","role":"agent","seat_locked":true},
         {"id":"10","user_id":"suspended","role":"agent","suspended_at":"2026-10-01T00:00:00Z"}]
        """,
    )

    private fun offered(me: String?) = members.filter { it.answersChats(me) }.map { it.userId }

    private val team = listOf("owner", "agent", "lead", "support", "sales")
    private val outOfService = listOf("paused", "suspended")

    @Test fun `staff are not on the list, except the operator taking it themselves`() {
        assertEquals(team + outOfService, offered("owner"))
        assertEquals(team + "admin" + outOfService, offered("admin"))
    }

    @Test fun `a suspended member or a paused seat is shown and refused`() {
        assertEquals(outOfService, members.filter { !it.canReceiveWork }.map { it.userId })
    }
}

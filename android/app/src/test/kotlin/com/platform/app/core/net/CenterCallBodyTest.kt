package com.platform.app.core.net

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/** What an accept or an end of a call-centre call says on the wire (`server/routes/callCenter.ts`). */
class CenterCallBodyTest {

    @Test
    fun `takeover false is sent, not left out as a default would be`() {
        // The API client's own settings (`ApiClient`).
        val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }
        assertEquals("""{"takeover":false}""", json.encodeToString(ApiClient.CenterCallBody(takeover = false)))
    }
}

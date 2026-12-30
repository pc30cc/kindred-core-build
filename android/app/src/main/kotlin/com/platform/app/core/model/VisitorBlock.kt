package com.platform.app.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Somebody a workspace blocked (`GET /api/visitor-blocks`). */
@Serializable
data class VisitorBlock(
    val id: String,
    @SerialName("conversation_id") val conversationId: String? = null,
    /** Their name, or whatever the workspace knows them by; null when it knows nothing. */
    val label: String? = null,
    @SerialName("ip_blocked") val ipBlocked: Boolean = false,
    @SerialName("blocked_by_name") val blockedByName: String? = null,
    @SerialName("created_at") val createdAt: String? = null,
)

@Serializable
data class VisitorBlocksResponse(val blocks: List<VisitorBlock> = emptyList())

/** Why a visitor is reported to the platform's support; [wire] is the server's word. */
enum class ReportReason(val wire: String) {
    HARASSMENT("harassment"),
    SPAM("spam"),
    SEXUAL("sexual"),
    THREAT("threat"),
    FRAUD("fraud"),
    OTHER("other"),
}

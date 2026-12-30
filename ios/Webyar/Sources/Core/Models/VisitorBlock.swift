import Foundation

/// Somebody a workspace blocked (`GET /api/visitor-blocks`).
struct VisitorBlock: Decodable, Identifiable, Sendable, Equatable {
    let id: String
    /// Their name, or whatever the workspace knows them by.
    let label: String?
    let ipBlocked: Bool?
    let blockedByName: String?
    let createdAt: Date?

    enum CodingKeys: String, CodingKey {
        case id, label
        case ipBlocked = "ip_blocked"
        case blockedByName = "blocked_by_name"
        case createdAt = "created_at"
    }
}

struct VisitorBlocksResponse: Decodable, Sendable {
    let blocks: [VisitorBlock]
}

/// Why a visitor is reported to the platform's support, in the server's words.
enum ReportReason: String, CaseIterable, Identifiable, Sendable {
    case harassment, spam, sexual, threat, fraud, other
    var id: String { rawValue }

    func label(_ l: Language) -> String {
        switch self {
        case .harassment: Str.reportReasonHarassment(l)
        case .spam: Str.reportReasonSpam(l)
        case .sexual: Str.reportReasonSexual(l)
        case .threat: Str.reportReasonThreat(l)
        case .fraud: Str.reportReasonFraud(l)
        case .other: Str.reportReasonOther(l)
        }
    }
}

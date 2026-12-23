import Foundation

/// The id something composed goes out under. A send whose answer never came may still have arrived,
/// and the server knows a repeat only by its id. So the same words for the same place keep their id
/// until they went out, and anything changed is a new one: under the old id the server could answer
/// with what it already sent.
///
/// An id is forgotten `keep` after its last try: the same words by then are something said again,
/// not that send repeated.
struct SendIds {
    private let keep: TimeInterval
    private var open: [[String]: (id: String, at: Date)] = [:]

    init(keep: TimeInterval) { self.keep = keep }

    /// The id to send this under. Taken for every try, the first included.
    mutating func id(for content: [String], now: Date = Date()) -> String {
        open = open.filter { now.timeIntervalSince($0.value.at) <= keep }
        let id = open[content]?.id ?? UUID().uuidString.lowercased()
        open[content] = (id, now)
        return id
    }

    /// It went out: the same words again are a new thing to send.
    mutating func sent(_ content: [String]) { open[content] = nil }
}

import Foundation

/// The id something composed goes out under. A send whose answer never came may still have arrived,
/// and the server knows a repeat only by its id. So the same words for the same place keep their id
/// until they went out, and anything changed is a new one: under the old id the server could answer
/// with what it already sent.
///
/// A mail that still carries a file it was tried with is the exception: it keeps its id whatever else
/// was changed. The server takes a file it already has a mail for only under that mail's id, and tells
/// a corrected mail from a repeated one by what it says.
///
/// An id is forgotten `keep` after its last try: the same words by then are something said again,
/// not that send repeated.
struct SendIds {
    private let keep: TimeInterval
    private var open: [[String]: (id: String, at: Date)] = [:]
    private var carried: [String: (id: String, at: Date)] = [:]

    init(keep: TimeInterval) { self.keep = keep }

    /// The id to send this under. Taken for every try, the first included.
    mutating func id(for content: [String], files: [String] = [], now: Date = Date()) -> String {
        open = open.filter { now.timeIntervalSince($0.value.at) <= keep }
        carried = carried.filter { now.timeIntervalSince($0.value.at) <= keep }
        let id = files.compactMap { carried[$0]?.id }.first ?? open[content]?.id ?? UUID().uuidString.lowercased()
        open[content] = (id, now)
        for file in files { carried[file] = (id, now) }
        return id
    }

    /// It went out: the same words again are a new thing to send.
    mutating func sent(_ content: [String]) {
        guard let id = open.removeValue(forKey: content)?.id else { return }
        carried = carried.filter { $0.value.id != id }
    }
}

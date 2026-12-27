import Foundation
import Observation

/// The contacts, a page at a time: the first when the screen opens, the next
/// each time its end comes near, and never one nobody scrolled to.
///
/// The shelf and the words searched for are the server's to answer, since the
/// phone holds only what was read so far; a shelf already read is kept until
/// the list is pulled down, so going back to it asks nothing.
///
/// A server from before the pages sends everybody at once. Then the whole is
/// kept here, narrowed here, and shown — and its devices asked about — a page
/// at a time all the same.
@MainActor
@Observable
final class ContactsViewModel {
    static let pageSize = 50

    private(set) var state: LoadState<[Contact]> = .loading
    /// Device and location per contact id, for the avatar's OS mark and flag.
    private(set) var visitors: [String: VisitorProfile] = [:]
    /// How many each shelf holds, once the server has said.
    private(set) var counts: ContactsCounts?
    /// An answer to the shelf and words now chosen is on its way.
    private(set) var isAsking = false
    private(set) var isLoadingMore = false
    /// The last page did not come: the end of the list offers to try again.
    private(set) var moreFailed = false
    var searchText = ""
    var shelf = ContactsShelf.all

    /// What the rows on screen answer.
    struct Question: Hashable {
        var shelf: ContactsShelf
        var words: String
    }

    private struct Page {
        var contacts: [Contact]
        var next: ContactsCursor?
    }

    private let api: any WebyarAPI
    private let pause: Duration
    /// Everybody, from a server that sends no pages; nil from one that does.
    private var whole: [Contact]?
    /// How far into `whole` the list has been scrolled.
    private var reach = pageSize
    private var next: ContactsCursor?
    private var answered = Question(shelf: .all, words: "")
    private var kept: [ContactsShelf: Page] = [:]
    /// Bumped by everything that replaces the list, so a page asked for
    /// before that is not added to it.
    private var generation = 0

    init(api: any WebyarAPI = Backend.current, pause: Duration = .milliseconds(350)) {
        self.api = api
        self.pause = pause
    }

    private var words: String { searchText.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// One letter would match nearly everybody: it narrows what is here, and
    /// the server is asked from the second on.
    var question: Question { Question(shelf: shelf, words: words.count >= 2 ? words : "") }

    var visible: [Contact] {
        if whole != nil { return Array(narrowed.prefix(reach)) }
        return narrowed
    }

    /// There is more to read below the last row.
    var hasMore: Bool {
        guard state.value != nil else { return false }
        return whole != nil ? narrowed.count > reach : next != nil && answered == question
    }

    /// Where the list ends now: another place after every page, one that
    /// brought nobody to show (all of it locked) included.
    var end: String { "\(visible.count)-\(next?.beforeID ?? "")" }

    private var narrowed: [Contact] {
        let all = whole ?? state.value ?? []
        let words = whole == nil && answered == question && !question.words.isEmpty ? "" : words.lowercased()
        return all.filter { contact in
            guard shelf.holds(contact) else { return false }
            guard !words.isEmpty else { return true }
            return [contact.name, contact.email, contact.phone, contact.visitorCode]
                .contains { $0?.lowercased().contains(words) == true }
        }
    }

    // MARK: - Reading

    /// The first look at a workspace.
    func load(workspaceID: String?, appState: AppState) async {
        generation += 1
        kept = [:]
        counts = nil
        visitors = [:]
        whole = nil
        next = nil
        guard let workspaceID else {
            state = .loaded([])
            return
        }
        state = .loading
        await first(question, workspaceID: workspaceID, appState: appState, keepsListOnFailure: false)
    }

    /// Pulled down: read again from the top.
    func refresh(workspaceID: String?, appState: AppState) async {
        guard let workspaceID else { return }
        await first(question, workspaceID: workspaceID, appState: appState, keepsListOnFailure: true, forgets: true)
    }

    /// Another shelf or other words were chosen.
    func answer(workspaceID: String?, appState: AppState) async {
        let asked = question
        guard let workspaceID, state.value != nil else { return }
        reach = Self.pageSize
        if whole != nil {
            // Typing narrows what is here; the devices of what is left are
            // asked about when it stops.
            try? await Task.sleep(for: pause)
            guard !Task.isCancelled else { return }
            await loadVisitors(visible, workspaceID: workspaceID)
            return
        }
        guard asked != answered else {
            isAsking = false
            return
        }
        if asked.words.isEmpty, let page = kept[asked.shelf] {
            generation += 1
            isAsking = false
            show(page, for: asked)
            return
        }
        isAsking = true
        if !asked.words.isEmpty {
            try? await Task.sleep(for: pause)
            guard !Task.isCancelled, asked == question else { return }
        }
        await first(asked, workspaceID: workspaceID, appState: appState, keepsListOnFailure: true)
    }

    /// The end of the list is near: the page after it.
    func more(workspaceID: String?, appState: AppState) async {
        guard let workspaceID, hasMore, !isLoadingMore else { return }
        if whole != nil {
            reach += Self.pageSize
            await loadVisitors(visible, workspaceID: workspaceID)
            return
        }
        let mine = generation
        let asked = answered
        isLoadingMore = true
        moreFailed = false
        defer { isLoadingMore = false }
        do {
            // A page can come back with nobody to show, when all of it is
            // locked: then the one after it, a few times at most.
            for _ in 0..<5 {
                guard let cursor = next else { return }
                let page = try await api.contactsPage(
                    workspaceID: workspaceID, shelf: asked.shelf, words: asked.words,
                    after: cursor, limit: Self.pageSize
                )
                guard mine == generation else { return }
                let known = Set((state.value ?? []).map(\.id))
                let fresh = page.contacts.filter { !known.contains($0.id) }
                show(Page(contacts: (state.value ?? []) + fresh, next: page.next), for: asked)
                await loadVisitors(fresh, workspaceID: workspaceID)
                guard fresh.isEmpty else { return }
            }
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            if mine == generation { moreFailed = true }
        }
    }

    private func first(
        _ asked: Question, workspaceID: String, appState: AppState,
        keepsListOnFailure: Bool, forgets: Bool = false
    ) async {
        generation += 1
        let mine = generation
        defer { if mine == generation { isAsking = false } }
        do {
            let page = try await api.contactsPage(
                workspaceID: workspaceID, shelf: asked.shelf, words: asked.words,
                after: nil, limit: Self.pageSize
            )
            guard mine == generation else { return }
            if forgets { kept = [:] }
            moreFailed = false
            reach = Self.pageSize
            if page.isWhole {
                whole = page.contacts
                counts = ContactsCounts(of: page.contacts)
                state = .loaded(page.contacts)
                answered = asked
            } else {
                whole = nil
                if let fresh = page.counts { counts = fresh }
                show(Page(contacts: page.contacts, next: page.next), for: asked)
            }
            await loadVisitors(visible, workspaceID: workspaceID)
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            guard mine == generation, !Self.isCancellation(error) else { return }
            if keepsListOnFailure, state.value != nil {
                // What is here stays, narrowed; its end offers to try again.
                moreFailed = asked != answered
            } else {
                state = .failed(error as? APIError ?? .transport)
            }
        }
    }

    /// Tries again what did not come: the shelf or the words, or the page.
    func retry(workspaceID: String?, appState: AppState) async {
        moreFailed = false
        if question == answered {
            await more(workspaceID: workspaceID, appState: appState)
        } else {
            await answer(workspaceID: workspaceID, appState: appState)
        }
    }

    private static func isCancellation(_ error: any Error) -> Bool {
        error is CancellationError || Task.isCancelled
    }

    private func show(_ page: Page, for asked: Question) {
        answered = asked
        next = page.next
        state = .loaded(page.contacts)
        if asked.words.isEmpty { kept[asked.shelf] = page }
    }

    /// The device and country behind each contact.
    ///
    /// One request for the whole page, never one per row — the same rule the
    /// inbox follows, and the same endpoint, so a visitor cannot appear as an
    /// Android phone from Türkiye on one screen and as a bare silhouette on
    /// the next. Decorative: a failure leaves the list rendering exactly as it is.
    /// A locked contact is not asked about: its row shows nothing of it.
    private func loadVisitors(_ contacts: [Contact], workspaceID: String) async {
        let ids = contacts.filter { !$0.isLocked && visitors[$0.id] == nil }.map(\.id)
        guard !ids.isEmpty else { return }
        guard let found = try? await api.visitorIntel(workspaceID: workspaceID, contactIDs: ids) else { return }
        visitors.merge(found) { _, new in new }
    }
}

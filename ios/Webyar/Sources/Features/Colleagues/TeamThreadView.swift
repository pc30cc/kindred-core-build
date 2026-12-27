import AVFoundation
import SwiftUI
import Observation

/// One day's worth of an internal thread, so the transcript can be broken up
/// the same way the visitor one is.
struct TeamMessageDay: Identifiable, Sendable {
    let id: Date
    let messages: [TeamMessage]
}

@MainActor
@Observable
final class TeamThreadViewModel {
    private(set) var state: LoadState<[TeamMessage]> = .loading
    /// Our own id, as the server reports it — which is how a message is known
    /// to be ours. Trusting the session's user id instead would be one more
    /// thing that can drift.
    private(set) var me: String?
    private(set) var isSending = false
    /// Why the last send did not go, for the alert that says so.
    private(set) var sendFailure: SendFailure?
    var sendFailed: Bool { sendFailure != nil }
    /// The photo waiting in the composer, if any.
    let photos = PhotoStager()
    /// Goes up each time the operator sends something, so the transcript
    /// follows it down.
    private(set) var sentCount = 0
    /// Why a reply typed on a banner did not go; its words are in the composer.
    var unsentReplyFailure: APIError?
    var draft = ""

    /// The file whose send just failed — a voice note exists nowhere else once
    /// recorded — kept for "Try again", with its id once uploaded.
    private(set) var failedAttachment: (pending: PendingAttachment, workspaceID: String, peerID: String)?

    private let api: any WebyarAPI
    @ObservationIgnored private weak var appState: AppState?
    /// Counts the thread's reads: only the newest one sent may write the
    /// thread, so a timer poll that left before a send cannot land after the
    /// send's reload and take the message just sent off the screen.
    @ObservationIgnored private var readSeq = 0
    /// The last message that failed, and the key it went out with: it may
    /// have arrived with only its answer lost, and then it is not sent twice.
    @ObservationIgnored private var lastFailedSend: (body: String, clientID: String, attachmentID: String?)?

    init(api: any WebyarAPI = Backend.current) {
        self.api = api
        photos.onUnauthorized = { [weak self] in await self?.appState?.handleUnauthorized() }
    }

    /// Something to send, and nothing holding it: a photo still uploading
    /// (or failed) keeps Send off until it is ready or taken out.
    var canSend: Bool {
        guard !isSending else { return false }
        if photos.photo != nil { return photos.attachmentID != nil }
        return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The same grouping the visitor transcript uses, including dropping a
    /// message with no timestamp: there is no day to file it under, and
    /// guessing one would put it in the wrong place rather than nowhere.
    func days(calendar: Calendar) -> [TeamMessageDay] {
        guard let messages = state.value else { return [] }
        let dated = messages
            .filter { $0.createdAt != nil }
            .sorted { ($0.createdAt ?? .distantPast) < ($1.createdAt ?? .distantPast) }

        var groups: [Date: [TeamMessage]] = [:]
        for message in dated {
            guard let created = message.createdAt else { continue }
            groups[calendar.startOfDay(for: created), default: []].append(message)
        }
        return groups.keys.sorted().map { TeamMessageDay(id: $0, messages: groups[$0] ?? []) }
    }

    func load(workspaceID: String?, peerID: String, appState: AppState) async {
        guard let workspaceID else {
            state = .loaded([])
            return
        }
        do {
            let response = try await api.teamThread(workspaceID: workspaceID, peerID: peerID)
            me = response.me
            state = .loaded(response.messages)
            try? await api.markTeamThreadRead(workspaceID: workspaceID, peerID: peerID)
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch let error as APIError {
            // Gone with its screen, not failed: the next visit reads again.
            guard !Task.isCancelled else { return }
            state = .failed(error)
        } catch {
            guard !Task.isCancelled else { return }
            state = .failed(.transport)
        }
    }

    /// Quietly, without blanking the thread — this runs on a timer.
    ///
    /// While a send is in flight too: an upload can take minutes, and what the
    /// colleague writes meanwhile is read as it arrives. The read after the
    /// send is newer than any of these, so none of them can take the message
    /// just sent off the screen.
    func poll(workspaceID: String?, peerID: String) async {
        guard let workspaceID else { return }
        readSeq += 1
        let mine = readSeq
        guard let response = try? await api.teamThread(workspaceID: workspaceID, peerID: peerID),
              mine == readSeq
        else { return }
        me = response.me
        state = .loaded(response.messages)
        await markReadIfNeeded(response, workspaceID: workspaceID, peerID: peerID)
    }

    /// Marks the thread read when something from the colleague is still
    /// unread in it.
    ///
    /// `load` marks read on opening; the timer and the reload after a send
    /// did not, so a message that arrived while the thread was open on screen
    /// stayed unread in the Colleagues list — and kept badging — although it
    /// had plainly been seen. Asking only when there is an unread message
    /// from them keeps a ten-second poll from writing every ten seconds.
    private func markReadIfNeeded(_ response: TeamThreadResponse, workspaceID: String, peerID: String) async {
        // Without knowing which side is ours, our own sent-and-not-yet-read
        // messages would look like theirs and mark on every tick.
        guard let me = response.me else { return }
        let unread = response.messages.contains { message in
            message.readAt == nil && message.senderId != me
        }
        guard unread else { return }
        try? await api.markTeamThreadRead(workspaceID: workspaceID, peerID: peerID)
    }

    func send(workspaceID: String?, peerID: String, appState: AppState) async {
        self.appState = appState
        let body = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSend, let workspaceID else { return }
        // The photo in the composer goes with the words, as one message.
        let photo = photos.takeForSending()
        let attachmentID = photo?.attachmentID

        // The same words (and photo) after a failure are the same message:
        // same key.
        let clientID: String
        if let failed = lastFailedSend, failed.body == body, failed.attachmentID == attachmentID {
            clientID = failed.clientID
        } else {
            clientID = UUID().uuidString
        }
        lastFailedSend = nil

        isSending = true
        sendFailure = nil
        // Cleared at once, as in the visitor chat: what is typed while this
        // one is on its way is the next message, not this one.
        draft = ""
        defer { isSending = false }
        do {
            try await api.sendTeamMessage(
                workspaceID: workspaceID, recipientID: peerID, body: body,
                clientMessageID: clientID, attachmentID: attachmentID
            )
            if let photo, let attachmentID {
                // Drawn from this phone's copy the moment the row arrives.
                AttachmentPreviews.store(photo.preview, for: attachmentID)
                photos.sent(photo)
            }
            await reload(workspaceID: workspaceID, peerID: peerID, appState: appState)
            sentCount += 1
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            draft = ChatViewModel.handedBack(body, to: draft)
            if let photo { photos.putBack(photo) }
            lastFailedSend = (body, clientID, attachmentID)
            sendFailure = SendFailure(error)
        }
    }

    /// A reply typed on this colleague's banner that did not go: back in the
    /// composer, above anything already being written.
    func takeBack(_ reply: UnsentReply) {
        let isEmpty = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        draft = isEmpty ? reply.body : reply.body + "\n" + draft
        // Sent again as it stands, it goes with the key the banner used.
        lastFailedSend = (reply.body, reply.clientID, nil)
        unsentReplyFailure = reply.error
    }

    /// Puts a picked photo in the composer and starts uploading it.
    ///
    /// Filed under the workspace with no conversation, as every internal
    /// file is.
    func stagePhoto(data: Data, fileName: String, mimeType: String, workspaceID: String?, appState: AppState) async {
        self.appState = appState
        guard let workspaceID else { return }
        let staged = await photos.stage(data: data, fileName: fileName, mimeType: mimeType) { [api] data, fileName, mimeType, onProgress in
            try await api.uploadAttachment(
                conversationID: nil, workspaceID: workspaceID,
                fileName: fileName, mimeType: mimeType, data: data, onProgress: onProgress
            )
        }
        if !staged { sendFailure = .unreadablePhoto }
    }

    /// A photo, a document or a voice note.
    ///
    /// Two steps, like the visitor chat: reserve a row and push the bytes,
    /// then hand the id to the message. The reservation carries no
    /// conversation — an internal file belongs to the workspace and to the
    /// operator who uploaded it, and the server checks both before it will
    /// let the message reference it.
    func sendAttachment(
        data: Data,
        fileName: String,
        mimeType: String,
        workspaceID: String?,
        peerID: String,
        appState: AppState
    ) async {
        guard let workspaceID else { return }
        let pending = PendingAttachment(data: data, fileName: fileName, mimeType: mimeType, caption: "", clientID: UUID().uuidString)
        await send(pending, workspaceID: workspaceID, peerID: peerID, appState: appState)
    }

    /// "Try again" on the failed send's alert.
    func retryFailedAttachment(appState: AppState) {
        guard let failed = failedAttachment else { return }
        failedAttachment = nil
        Task { await send(failed.pending, workspaceID: failed.workspaceID, peerID: failed.peerID, appState: appState) }
    }

    private func send(_ pending: PendingAttachment, workspaceID: String, peerID: String, appState: AppState) async {
        guard !isSending else { return }
        var pending = pending
        isSending = true
        sendFailure = nil
        failedAttachment = nil
        defer { isSending = false }
        do {
            let attachmentID: String
            if let uploaded = pending.attachmentID {
                attachmentID = uploaded
            } else {
                attachmentID = try await api.uploadAttachment(
                    conversationID: nil,
                    workspaceID: workspaceID,
                    fileName: pending.fileName,
                    mimeType: pending.mimeType,
                    data: pending.data
                )
                pending.attachmentID = attachmentID
            }
            try await api.sendTeamMessage(
                workspaceID: workspaceID, recipientID: peerID, body: "",
                clientMessageID: pending.clientID, attachmentID: attachmentID
            )
            await reload(workspaceID: workspaceID, peerID: peerID, appState: appState)
            sentCount += 1
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            failedAttachment = (pending, workspaceID, peerID)
            sendFailure = SendFailure(error)
        }
    }

    /// Re-reads the thread without blanking it.
    ///
    /// `load` sets `.loading`, which after a send would throw the transcript
    /// away and put a spinner where the operator's own message just appeared.
    private func reload(workspaceID: String, peerID: String, appState: AppState) async {
        readSeq += 1
        let mine = readSeq
        do {
            let response = try await api.teamThread(workspaceID: workspaceID, peerID: peerID)
            guard mine == readSeq else { return }
            me = response.me
            state = .loaded(response.messages)
            await markReadIfNeeded(response, workspaceID: workspaceID, peerID: peerID)
        } catch APIError.unauthorized {
            await appState.handleUnauthorized()
        } catch {
            // The message went; only the refresh failed. The ten-second poll
            // will pick it up.
        }
    }

    func dismissSendError() {
        sendFailure = nil
        failedAttachment = nil
    }
}

/// One colleague's thread. The same transcript rules as the visitor chat —
/// us on the right, them on the left, in every language — so the two screens
/// read the same way round.
struct TeamThreadView: View {
    let colleague: Colleague

    @Environment(AppState.self) private var appState
    @Environment(\.locale) private var locale
    @State private var model = TeamThreadViewModel()
    @FocusState private var isWriting: Bool
    /// Read so the call buttons step aside while a call is on.
    @State private var calls = CallManager.shared
    /// The microphone was refused, so no call was placed.
    @State private var callNeedsMicrophone = false

    private var language: Language { appState.language }
    private var workspaceID: String? { appState.selectedWorkspace?.id }

    var body: some View {
        transcript
            .background(Theme.Palette.background)
            .scrollDismissesKeyboard(.interactively)
            // `spacing: 0`, like the visitor chat: the default leaves a gap
            // between the transcript and the composer that the bar's own
            // material then shows through.
            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
            .navigationTitle(colleague.displayName)
            .pageBar(colleague.displayName, icon: "person.fill")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { callButtons }
            .alert(Str.teamCallNeedsMicrophone(language), isPresented: $callNeedsMicrophone) {
                Button(Str.pushOpenSettings(language)) {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                }
                Button(Str.cancel(language), role: .cancel) {}
            }
            // No banner for the thread on screen, and none left behind for it
            // once it has been read.
            .onAppear {
                PushController.shared.viewingColleague = colleague.userId
                if let workspaceID {
                    PushController.clearDelivered(.colleague(workspaceID: workspaceID, peerID: colleague.userId))
                }
            }
            .onDisappear {
                guard PushController.shared.viewingColleague == colleague.userId else { return }
                PushController.shared.viewingColleague = nil
            }
            .takesUnsentReplies(
                for: workspaceID.map { .colleague(workspaceID: $0, peerID: colleague.userId) },
                language: language, failure: $model.unsentReplyFailure, take: model.takeBack
            )
            .task(id: colleague.userId) {
                await model.load(
                    workspaceID: workspaceID, peerID: colleague.userId, appState: appState
                )
            }
            // Live: a message or a read in this thread, heard on the
            // operator's own team channel, reads it at once — and so does
            // coming back to the app. A poll stays underneath as the safety
            // net (every 10 s without the channel, as the console does; every
            // 30 s with it), and only while the app is in front of the operator.
            .task(id: colleague.userId) {
                let sync = SyncCoordinator.shared
                while !Task.isCancelled {
                    let interval = sync.teamRealtimeConnected
                        ? CachePolicy.teamThreadSafetyInterval
                        : CachePolicy.teamThreadPollInterval
                    try? await Task.sleep(for: .seconds(interval))
                    guard !Task.isCancelled else { return }
                    guard sync.isForeground else { continue }
                    await model.poll(workspaceID: workspaceID, peerID: colleague.userId)
                }
            }
            .task(id: colleague.userId) {
                for await event in SyncCoordinator.shared.events() {
                    switch event {
                    case .team(let peerID) where peerID == nil || peerID == colleague.userId:
                        await model.poll(workspaceID: workspaceID, peerID: colleague.userId)
                    case .resync:
                        await model.poll(workspaceID: workspaceID, peerID: colleague.userId)
                    default:
                        continue
                    }
                }
            }
            .alert(
                model.sendFailure?.title(language) ?? "",
                isPresented: Binding(
                    get: { model.sendFailed },
                    set: { if !$0 { model.dismissSendError() } }
                )
            ) {
                if model.failedAttachment != nil {
                    Button(Str.retry(language)) { model.retryFailedAttachment(appState: appState) }
                }
                Button(Str.cancel(language), role: .cancel) { model.dismissSendError() }
            } message: {
                if let message = model.sendFailure?.message(language) { Text(message) }
            }
    }

    @ViewBuilder
    private var transcript: some View {
        switch model.state {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)

        case .failed:
            ErrorStateView(
                title: Str.offlineTitle(language),
                message: Str.offlineBody(language),
                retryTitle: Str.retry(language),
                onRetry: {
                    Task {
                        await model.load(
                            workspaceID: workspaceID, peerID: colleague.userId, appState: appState
                        )
                    }
                }
            )

        case .loaded:
            let days = model.days(calendar: calendar)
            if days.isEmpty {
                EmptyStateView(
                    systemImage: "bubble.left.and.bubble.right",
                    title: Str.colleagueThreadEmpty(language),
                    message: ""
                )
                .frame(maxHeight: .infinity)
            } else {
                PinnedScrollView(
                    conversationKey: colleague.userId,
                    revision: revisionOf(days),
                    follow: model.sentCount
                ) {
                    LazyVStack(spacing: Theme.Space.xxs) {
                        ForEach(days) { day in
                            Section {
                                ForEach(Array(day.messages.enumerated()), id: \.element.id) { index, message in
                                    TeamMessageRow(
                                        message: message,
                                        isOutgoing: message.senderId == (model.me ?? ""),
                                        // One face at the foot of a run, the
                                        // same rule the visitor transcript
                                        // follows.
                                        showsAvatar: Self.endsRun(
                                            day.messages, at: index, me: model.me ?? ""
                                        ),
                                        colleague: colleague,
                                        language: language,
                                        locale: locale,
                                        callBack: message.call.flatMap { callBack(for: $0.channel) }
                                    )
                                }
                            } header: {
                                DayHeader(text: Format.dayHeader(day.id, locale: locale))
                            }
                        }
                    }
                    .padding(.horizontal, Theme.screenInset)
                    .padding(.vertical, Theme.Space.md)
                }
                .simultaneousGesture(TapGesture().onEnded { isWriting = false })
            }
        }
    }

    /// A run ends when the next message is from the other person — and at a
    /// call's line, which stands on its own: its time is inside it, so the
    /// words before it keep theirs underneath.
    private static func endsRun(_ messages: [TeamMessage], at index: Int, me: String) -> Bool {
        guard index + 1 < messages.count else { return true }
        if messages[index].call != nil || messages[index + 1].call != nil { return true }
        return (messages[index + 1].senderId == me) != (messages[index].senderId == me)
    }

    /// Enough to notice a new or changed message without depending on the
    /// count alone, which a replaced message leaves untouched.
    private func revisionOf(_ days: [TeamMessageDay]) -> Int {
        var hasher = Hasher()
        hasher.combine(days.reduce(0) { $0 + $1.messages.count })
        hasher.combine(days.last?.messages.last?.id ?? "")
        return hasher.finalize()
    }

    /// The same composer the visitor chat uses.
    ///
    /// It used to be a hand-rolled field and send button, which is why the
    /// internal inbox could only ever send words: no paperclip, no voice note,
    /// no emoji, no saved replies. There was never a reason for the two
    /// screens to be different — a colleague is a person you send a screenshot
    /// to more often than a visitor is — and the difference only meant one of
    /// them got every improvement and the other got none.
    private var composer: some View {
        @Bindable var model = model

        return Composer(
            text: $model.draft,
            placeholder: Str.messagePlaceholder(language),
            sendLabel: Str.send(language),
            canSend: canSend,
            isSending: model.isSending,
            capabilities: capabilities,
            language: language,
            // No AI ever owns an internal thread, so this is never shown.
            isWriting: $isWriting,
            onSend: {
                Task {
                    await model.send(
                        workspaceID: workspaceID, peerID: colleague.userId, appState: appState
                    )
                }
            },
            onAttach: { data, name, mime in
                Task {
                    await model.sendAttachment(
                        data: data, fileName: name, mimeType: mime,
                        workspaceID: workspaceID, peerID: colleague.userId, appState: appState
                    )
                }
            },
            // No saved replies here. They are written to answer a visitor —
            // "thanks for getting in touch", "let me look into that" — and
            // the reader in this thread is a colleague. Offering them meant
            // offering a drawer of the wrong register, and the one they
            // would reach for most, the greeting, is the one with
            // `{{contact.name}}` in it, which has nothing to resolve to.
            shortcuts: nil,
            stagedPhoto: model.photos.photo,
            onStagePhoto: { data, name, mime in
                Task {
                    await model.stagePhoto(
                        data: data, fileName: name, mimeType: mime,
                        workspaceID: workspaceID, appState: appState
                    )
                }
            },
            onRemovePhoto: { model.photos.discard() },
            onRetryPhoto: { model.photos.retry() }
        )
    }

    /// A voice call and a video call with this colleague — here and nowhere
    /// else in the app — each only when the plan has that kind
    /// (`AppState.teamCallAllowed`), and neither while a call is on.
    @ToolbarContentBuilder
    private var callButtons: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            ForEach([CallChannel.audio, .video].filter { appState.teamCallAllowed($0) }) { channel in
                Button {
                    Task { await call(channel) }
                } label: {
                    Image(systemName: channel.icon).barBubble()
                }
                .disabled(calls.call.map { !$0.phase.isOver } ?? false)
                .accessibilityLabel(channel == .video ? Str.teamCallVideoAction(language) : Str.teamCallVoiceAction(language))
            }
        }
        .withoutGlass()
    }

    /// A call's line calls back with its own channel — through the same
    /// entry, and under the same gate, as the toolbar's buttons: only when
    /// the plan has that kind of call, and not while a call is on.
    private func callBack(for channel: CallChannel) -> TeamCallBack? {
        guard appState.teamCallAllowed(channel) else { return nil }
        return TeamCallBack(isDisabled: calls.call.map { !$0.phase.isOver } ?? false) {
            Task { await call(channel) }
        }
    }

    /// Asked before the colleague's phone rings, as a visitor call asks
    /// before the visitor is invited: iOS records silence rather than failing
    /// when the microphone is refused, and its own question arriving after
    /// the answer lands in the middle of the call. The camera's answer is the
    /// call's to handle — refused, a video call goes on as voice.
    private func call(_ channel: CallChannel) async {
        guard await AVAudioApplication.requestRecordPermission() else {
            callNeedsMicrophone = true
            return
        }
        if channel == .video {
            _ = await AVCaptureDevice.requestAccess(for: .video)
        }
        guard let workspaceID else { return }
        calls.place(to: colleague, channel: channel, workspaceID: workspaceID)
    }

    /// Every composer tool: an internal thread has no AI to hand over to, and
    /// the plan's `widget_*` keys govern the customer-facing website widget,
    /// not what operators send each other.
    private var capabilities: ComposerCapabilities { .team }


    private var calendar: Calendar { Format.workingCalendar(locale) }

    private var canSend: Bool { model.canSend }
}

private struct TeamMessageRow: View {
    let message: TeamMessage
    let isOutgoing: Bool
    let showsAvatar: Bool
    let colleague: Colleague
    let language: Language
    let locale: Locale
    /// Calling back from a call's line; nil where the plan has no such call.
    var callBack: TeamCallBack? = nil

    @Environment(AppState.self) private var appState

    private var size: CGFloat { Theme.Size.avatarSmall - 4 }

    /// Keeps the gutter whether or not a face is drawn, so every bubble in a
    /// run starts on the same line instead of stepping in and out.
    @ViewBuilder
    private var avatarSlot: some View {
        Group {
            if showsAvatar {
                if isOutgoing {
                    Avatar(
                        name: appState.session.user?.displayName ?? "—",
                        imageURL: appState.myAvatarURL,
                        size: size,
                        subject: .member
                    )
                } else {
                    Avatar(name: colleague.displayName, imageURL: colleague.avatarURL, size: size, subject: .member)
                }
            } else {
                Color.clear
            }
        }
        .frame(width: size, height: size)
    }

    var body: some View {
        if let call = message.call {
            callLine(call)
        } else {
            messageLine
        }
    }

    /// A colleague call's line: a call bubble on the caller's side, with its
    /// time inside it, and nothing to select, copy or quote
    /// (`TeamCallLogBubble`).
    private func callLine(_ call: TeamChatCall) -> some View {
        HStack(alignment: .bottom, spacing: Theme.Space.xs) {
            if isOutgoing { Spacer(minLength: Theme.Space.xl) }
            if !isOutgoing { avatarSlot.accessibilityHidden(true) }

            TeamCallLogBubble(
                call: call,
                viewerIsCaller: TeamCallLog.viewerIsCaller(call, peerID: colleague.userId),
                isOutgoing: isOutgoing,
                time: Format.bubbleTime(message.createdAt, locale: locale),
                language: language,
                callBack: callBack
            )

            if isOutgoing { avatarSlot.accessibilityHidden(true) }
            if !isOutgoing { Spacer(minLength: Theme.Space.xl) }
        }
        // Physical sides, as every other line.
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(A11y.messageRow(message.id))
    }

    private var messageLine: some View {
        VStack(alignment: isOutgoing ? .trailing : .leading, spacing: Theme.Space.xxs) {
            HStack(alignment: .bottom, spacing: Theme.Space.xs) {
                if isOutgoing { Spacer(minLength: Theme.Space.xl) }
                if !isOutgoing { avatarSlot }

                VStack(alignment: isOutgoing ? .trailing : .leading, spacing: Theme.Space.xxs) {
                    if let attachment = message.attachment {
                        AttachmentView(
                            attachment: attachment,
                            isOutgoing: isOutgoing,
                            language: language,
                            hasBeak: (message.body ?? "").isEmpty
                        )
                        .environment(\.layoutDirection, language.layoutDirection)
                    }

                    if let body = message.body, !body.trimmingCharacters(in: .whitespaces).isEmpty {
                        Text(body)
                            .font(Theme.Typo.message)
                            .foregroundStyle(isOutgoing
                                ? Theme.Palette.bubbleOutgoingText
                                : Theme.Palette.bubbleIncomingText)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, Theme.Space.md)
                            .padding(.vertical, Theme.Space.sm + 2)
                            .environment(\.layoutDirection, language.layoutDirection)
                            .chatBubble(
                                isOutgoing ? Theme.Palette.bubbleOutgoing : Theme.Palette.bubbleIncoming,
                                hasBeak: true,
                                pointsRight: isOutgoing
                            )
                            .textSelection(.enabled)
                    }
                }

                if isOutgoing { avatarSlot }
                if !isOutgoing { Spacer(minLength: Theme.Space.xl) }
            }

            // Only under the last bubble of a run: a timestamp on every line
            // of a three-line reply is noise, the same as a repeated face.
            if showsAvatar {
                Text(Format.bubbleTime(message.createdAt, locale: locale))
                    .font(.app(.caption2))
                    .foregroundStyle(Theme.Palette.labelTertiary)
                    .padding(.horizontal, size + Theme.Space.sm)
                    .environment(\.layoutDirection, language.layoutDirection)
            }
        }
        // Same rule as the visitor transcript: the side is physical, so it
        // does not swap when the interface turns around.
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(A11y.messageRow(message.id))
    }
}

import SwiftUI
import UniformTypeIdentifiers

/// The detail column of the inbox: the open thread, or a quiet placeholder.
struct ChatView: View {
    let inbox: InboxModel
    @Environment(AppModel.self) private var app

    var body: some View {
        if let chat = inbox.chat {
            GeometryReader { g in
                ThreadView(chat: chat, columnWidth: g.size.width)
            }
            .id(chat.id)
        } else {
            VStack(spacing: 18) {
                EmptyState(systemImage: "bubble.left.and.text.bubble.right", title: app.strings["noConversationSelected"], message: app.strings["noConversationSelectedBody"])
                CampaignCard(placement: "chat_empty").frame(width: 420)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.chatBackground)
        }
    }
}

/// One thread: the header with the conversation's actions in the toolbar,
/// the messages with their files, the glass reply box, and the details
/// inspector beside it.
struct ThreadView: View {
    let chat: ChatModel
    @Environment(AppModel.self) private var app
    /// The whole column, details included: the details only show beside a
    /// thread that has room for both, as on Windows (wider than 820).
    let columnWidth: CGFloat
    @State private var dropping = false

    /// The details sit beside the thread when both fit; in a narrower window they float over the
    /// thread's end edge instead — never simply gone with their button greyed out.
    private var detailsBeside: Bool { columnWidth >= 700 }
    /// Beside: the saved preference. Floating: only once asked for in this narrow window, so a
    /// small window does not open every thread with the details over it.
    private var showDetails: Bool { detailsBeside ? app.settings.detailsOpen : app.detailsFloating }
    private var detailsWidth: CGFloat { columnWidth >= 960 ? 300 : 280 }
    private var width: CGFloat { columnWidth - (showDetails && detailsBeside ? detailsWidth : 0) }

    var body: some View {
        // Beside the thread, at its end edge. Not `.inspector`: in a right-to-left
        // window it reserves the space on one side and draws on the other.
        HStack(spacing: 0) {
            thread
            // No insertion transition: the column's width is first measured as zero and then its real
            // size, which inserts and removes the panel in a blink — an animated transition could be
            // left mid-way, the space kept and the panel invisible.
            if showDetails && detailsBeside {
                Divider()
                DetailsPanel(chat: chat)
                    .frame(width: detailsWidth)
                    .background(Palette.surface2.opacity(0.6))
            }
        }
        #if DEBUG
        .onChange(of: columnWidth, initial: true) { _, w in
            Log.write("[layout] thread column=\(Int(w)) beside=\(detailsBeside) details=\(showDetails) open=\(app.settings.detailsOpen)")
        }
        #endif
        .overlay(alignment: .trailing) {
            if showDetails && !detailsBeside {
                DetailsPanel(chat: chat)
                    .frame(width: min(300, columnWidth - 40))
                    .frame(maxHeight: .infinity)
                    .background(Palette.surface)
                    .overlay(alignment: .leading) { Divider() }
                    .overlay(alignment: .topLeading) {
                        Button { withAnimation(.smooth(duration: 0.22)) { app.detailsFloating = false } } label: {
                            Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).frame(width: 22, height: 22)
                        }
                        .buttonStyle(.borderless)
                        .foregroundStyle(Palette.text2)
                        .background(Palette.elevated, in: Circle())
                        .padding(10)
                        .help(app.strings["close"])
                    }
                    .shadow(color: .black.opacity(0.18), radius: 16, x: 0, y: 0)
            }
        }
    }

    private var thread: some View {
        MessagesView(chat: chat)
            .background(Palette.chatBackground)
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                ThreadHeader(chat: chat, width: width, detailsBeside: detailsBeside)
                // This conversation's call slides down from under the header, and back up when it ends.
                VStack(spacing: 0) {
                    if let call = CallCoordinator.shared.docksHere(conversationId: chat.conversation?.id) {
                        DockedCallPanel(call: call)
                            .transition(.move(edge: .top).combined(with: .opacity))
                    }
                }
                .clipped()
                .animation(.smooth(duration: 0.32), value: CallCoordinator.shared.docksHere(conversationId: chat.conversation?.id) != nil)
                if let notice = chat.notice {
                    Banner(severity: notice.severity, message: notice.message,
                           actionTitle: notice.retry ? app.strings["retry"] : nil,
                           action: notice.retry ? { chat.retryFailed() } : nil,
                           onClose: { chat.notice = nil })
                        .padding(.horizontal, 14)
                        .padding(.top, 8)
                        .transition(.move(edge: .top).combined(with: .opacity))
                } else if chat.hasFailed {
                    // Closing the error, or another notice replacing it, must not leave unsent messages with no Retry.
                    Banner(severity: .error, message: app.strings["sendFailed"],
                           actionTitle: app.strings["retry"], action: { chat.retryFailed() })
                        .padding(.horizontal, 14)
                        .padding(.top, 8)
                        .transition(.move(edge: .top).combined(with: .opacity))
                } else if chat.offline && !chat.rows.isEmpty {
                    // No connection: the thread on show is the copy saved on this Mac, and says so.
                    Banner(severity: .info, message: app.strings["offlineSavedCopy"])
                        .padding(.horizontal, 14)
                        .padding(.top, 8)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                ComposerView(chat: chat)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 14)
                    .padding(.top, 6)
            }
            .overlay {
                if dropping && !chat.aiMode {
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .strokeBorder(Palette.brand, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                        .background(Palette.brand.opacity(0.06), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay(Label(app.strings["attachFile"], systemImage: "paperclip").appFont(15, .semibold).foregroundStyle(Palette.brand))
                        .padding(12)
                        .allowsHitTesting(false)
                }
            }
            .onDrop(of: [.fileURL], isTargeted: $dropping) { providers in
                // Not while recording: the note would take the card's one file slot over the dropped file.
                guard !chat.aiMode, !chat.recorder.isRecording, let p = providers.first else { return false }
                _ = p.loadObject(ofClass: URL.self) { url, _ in
                    if let url { Task { @MainActor in chat.attach(url: url) } }
                }
                return true
            }
            .animation(.smooth(duration: 0.2), value: chat.notice)
    }

}

// MARK: - Header

struct ThreadHeader: View {
    let chat: ChatModel
    /// The thread area's width: the action labels fold into icons when it is narrow.
    var width: CGFloat
    /// Whether the details sit beside the thread (the saved preference) or float over it (this window only).
    var detailsBeside = true
    @Environment(AppModel.self) private var app

    var body: some View {
        let s = app.strings
        let c = chat.conversation
        HStack(spacing: 12) {
            AvatarView(name: c?.contacts?.name, email: c?.contacts?.email, os: c?.visitorOs, countryCode: c?.visitorCountryCode,
                       imageURL: c?.contacts?.avatarUrl, size: 40, presence: c?.status)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(c.map { Display.conversationName($0, s) } ?? s["unknownVisitor"]).appFont(14.5, .bold).lineLimit(1)
                    if let c { chips(c, s) }
                }
                if let c {
                    let sub = [c.contacts?.email, app.assigneeName(c.assignedTo)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                    Text(sub).appFont(11.5).foregroundStyle(Palette.text2).lineLimit(1)
                }
            }
            .layoutPriority(1)
            Spacer(minLength: 8)
            if let c { actions(c, s) }
            Button {
                // Animated only when the operator opens or closes it.
                withAnimation(.smooth(duration: 0.22)) {
                    if detailsBeside {
                        app.settings.detailsOpen.toggle()
                    } else {
                        app.detailsFloating.toggle()
                    }
                }
                if detailsBeside { app.saveSettings() }
            } label: {
                Image(systemName: "sidebar.trailing").frame(width: 18, height: 18)
            }
            .glassButton()
            .buttonBorderShape(.circle)
            .help(s["details"])
            .keyboardShortcut("i", modifiers: [.command, .option])
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .glassCard(18)
        .padding(.horizontal, 12)
        .padding(.top, 8)
    }

    @ViewBuilder private func chips(_ c: Conversation, _ s: Strings) -> some View {
        let st = Palette.status(c.status)
        Chip(text: Display.statusLabel(c.status, s), foreground: st.0, background: st.1)
        if [ConversationPriority.high, ConversationPriority.urgent, ConversationPriority.low].contains(c.priority ?? "") {
            let p = Palette.priority(c.priority)
            Chip(text: Display.priorityLabel(c.priority, s), foreground: p.0, background: p.1)
        }
        if c.isAiManaged {
            Chip(text: s["navInboxAi"], foreground: Palette.ai, background: Palette.aiSoft, systemImage: "sparkles")
        }
        if c.isSpam == true {
            Chip(text: s["spam"], foreground: Palette.danger, background: Palette.dangerSoft, systemImage: "xmark.bin")
                .help(s["spamTip"])
        }
    }

    @ViewBuilder private func actions(_ c: Conversation, _ s: Strings) -> some View {
        let wide = width > 900
        // No calls while the AI has the visitor, and only what the plan and the platform allow.
        let calls = !c.isResolved && !c.isAiManaged
        GlassGroup(spacing: 6) {
            HStack(spacing: 6) {
                if calls && app.plan.voiceCalls {
                    Button { CallCoordinator.shared.start(app: app, conversation: c, channel: "audio") } label: {
                        Image(systemName: "phone").frame(width: 18, height: 18)
                    }
                    .glassButton()
                    .buttonBorderShape(.circle)
                    .help(s["voiceCall"])
                }
                if calls && app.plan.videoCalls {
                    Button { CallCoordinator.shared.start(app: app, conversation: c, channel: "video") } label: {
                        Image(systemName: "video").frame(width: 18, height: 18)
                    }
                    .glassButton()
                    .buttonBorderShape(.circle)
                    .help(s["videoCall"])
                }
                if !c.isResolved && (c.isAiManaged || c.assignedTo != app.user?.id) && app.user != nil {
                    Button { chat.assignToMe() } label: {
                        Label(c.isAiManaged ? s["takeOver"] : s["assignToMe"], systemImage: c.isAiManaged ? "person.wave.2" : "person.badge.plus")
                            .labelStyle(AdaptiveLabelStyle(showTitle: wide))
                    }
                    .glassButton()
                    .help(c.isAiManaged ? s["takeOver"] : s["assignToMe"])
                    .disabled(chat.busy)
                }
                Button { chat.toggleStatus() } label: {
                    Label(c.isResolved ? s["reopen"] : s["markResolved"], systemImage: c.isResolved ? "arrow.uturn.backward" : "checkmark")
                        .labelStyle(AdaptiveLabelStyle(showTitle: wide))
                }
                .prominentButton(tint: c.isResolved ? Palette.brand : Palette.success)
                .help(c.isResolved ? s["reopen"] : s["markResolved"])
                .disabled(chat.busy)
                .keyboardShortcut("e", modifiers: [.command, .shift])
                let spam = c.isSpam == true
                Button { chat.toggleSpam() } label: {
                    Label(s[spam ? "notSpam" : "markSpam"], systemImage: spam ? "tray.and.arrow.up" : "xmark.bin")
                        .labelStyle(AdaptiveLabelStyle(showTitle: false))
                        .frame(width: 18, height: 18)
                        .foregroundStyle(spam ? Palette.brand : Palette.danger)
                }
                .glassButton()
                .buttonBorderShape(.circle)
                .help(s[spam ? "notSpam" : "markSpamTip"])
                .accessibilityLabel(s[spam ? "notSpam" : "markSpam"])
                .disabled(chat.busy)
                ConversationMenu(chat: chat, conversation: c)
            }
        }
    }
}

/// Icon and title, or the icon alone when there is no room.
struct AdaptiveLabelStyle: LabelStyle {
    var showTitle: Bool
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) {
            configuration.icon
            if showTitle { configuration.title }
        }
    }
}

/// Priority, transfer and unassign — the "more" menu.
struct ConversationMenu: View {
    let chat: ChatModel
    let conversation: Conversation
    @Environment(AppModel.self) private var app
    @State private var members: [WorkspaceMember] = []

    var body: some View {
        let s = app.strings
        let c = conversation
        Menu {
            Menu {
                ForEach(ConversationPriority.all, id: \.self) { p in
                    Toggle(Display.priorityLabel(p, s), isOn: Binding(get: { (c.priority ?? ConversationPriority.normal) == p }, set: { _ in chat.setPriority(p) }))
                }
            } label: { Label(s["changePriority"], systemImage: "flag") }
            Menu {
                let active = members.filter { $0.takesConversations(me: app.user?.id) }
                if active.isEmpty { Text(s["noResults"]) }
                ForEach(active) { m in
                    Toggle(m.displayName, isOn: Binding(get: { m.userId == c.assignedTo }, set: { _ in chat.transfer(to: m.userId) }))
                }
            } label: { Label(s["transferConversation"], systemImage: "arrow.left.arrow.right") }
            if c.assignedTo != nil {
                Button { chat.unassign() } label: { Label(s["unassigned"], systemImage: "person.crop.circle.badge.xmark") }
            }
        } label: {
            Image(systemName: "ellipsis").frame(width: 18, height: 18)
        }
        .menuIndicator(.hidden)
        .glassButton()
        .buttonBorderShape(.circle)
        .fixedSize()
        .help(s["conversationActions"])
        .task { members = (try? await app.loadMembers()) ?? [] }
    }
}

// MARK: - Messages

struct MessagesView: View {
    let chat: ChatModel
    @Environment(AppModel.self) private var app

    var body: some View {
        PinnedMessageList(threadId: chat.id, lastId: chat.rows.last?.id, sentCount: chat.sentCount, isEmpty: chat.rows.isEmpty,
                          refit: CallCoordinator.shared.docksHere(conversationId: chat.conversation?.id) != nil) {
            ForEach(chat.rows) { row in
                MessageRowView(row: row, conversation: chat.conversation,
                               onRetry: row.failed ? { chat.retryFailed(row.clientId) } : nil,
                               onDiscard: row.failed ? { chat.discardFailed(row.clientId) } : nil)
                    .id(row.id)
            }
        }
        .overlay { if chat.loading && chat.rows.isEmpty { ProgressView() } }
    }
}

struct MessageRowView: View {
    let row: ChatRow
    let conversation: Conversation?
    /// A message that did not go out: send it again, or give it up.
    var onRetry: (() -> Void)? = nil
    var onDiscard: (() -> Void)? = nil
    @Environment(AppModel.self) private var app

    var body: some View {
        switch row.side {
        case .day:
            HStack(spacing: 12) {
                line
                Text(row.body).appFont(11, .semibold).foregroundStyle(Palette.text3)
                line
            }
            .padding(.top, 14)
            .padding(.bottom, 8)
        case .system:
            Text(row.body)
                .appFont(11.5)
                .foregroundStyle(Palette.text2)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .glassCapsule()
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity)
        case .incoming:
            HStack(alignment: .bottom, spacing: 10) {
                avatarSlot {
                    AvatarView(name: row.avatarName, email: conversation?.contacts?.email, os: conversation?.visitorOs,
                               imageURL: row.avatarURL, size: 30)
                }
                bubbleStack(outgoing: false)
                Spacer(minLength: 60)
            }
        case .outgoing:
            HStack(alignment: .bottom, spacing: 10) {
                Spacer(minLength: 60)
                bubbleStack(outgoing: true)
                avatarSlot {
                    AvatarView(name: row.avatarName, imageURL: row.avatarURL, size: 30, kind: row.isAi ? .ai : .operator)
                }
            }
            .opacity(row.pending ? 0.6 : 1)
        }
    }

    private var line: some View { Rectangle().fill(Palette.line).frame(height: 1) }

    @ViewBuilder private func avatarSlot<A: View>(@ViewBuilder _ avatar: () -> A) -> some View {
        ZStack {
            if row.showAvatar { avatar() }
        }
        .frame(width: 30)
        .padding(.bottom, row.showMeta ? 20 : 0)
    }

    private func bubbleStack(outgoing: Bool) -> some View {
        VStack(alignment: outgoing ? .trailing : .leading, spacing: 4) {
            if outgoing && row.isAi {
                Label(row.senderName, systemImage: "sparkles").appFont(10.5, .semibold).foregroundStyle(Palette.ai).padding(.horizontal, 8)
            }
            ForEach(row.attachments) { a in
                AttachmentView(attachment: a, outgoing: outgoing)
            }
            if !row.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                bubble(outgoing: outgoing)
            }
            if row.showMeta {
                HStack(spacing: 4) {
                    if row.failed { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Palette.danger) }
                    if row.pending { Image(systemName: "clock").font(.system(size: 9)) }
                    Text(row.meta)
                    if row.failed, let onRetry, let onDiscard {
                        Button(app.strings["retry"], action: onRetry).buttonStyle(.link).padding(.leading, 4)
                        Button(app.strings["discardUnsent"], action: onDiscard).buttonStyle(.link)
                    }
                }
                .appFont(10.5)
                .foregroundStyle(row.failed ? Palette.danger : Palette.text3)
                .padding(.horizontal, 8)
                .padding(.bottom, 4)
            }
        }
        .frame(maxWidth: 560, alignment: outgoing ? .trailing : .leading)
    }

    private func bubble(outgoing: Bool) -> some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: outgoing ? 18 : 6, bottomTrailingRadius: outgoing ? 6 : 18, topTrailingRadius: 18, style: .continuous)
        let rtl = Display.isRightToLeft(firstStrong(row.body))
        return Text(row.body)
            .appFont(13.5)
            .lineSpacing(3)
            .textSelection(.enabled)
            // Leading is the reading side in either direction: right for Persian, left otherwise.
            .multilineTextAlignment(.leading)
            .environment(\.layoutDirection, rtl ? .rightToLeft : .leftToRight)
            .foregroundStyle(outgoing ? Color.white : Palette.text)
            .padding(.horizontal, 14)
            .padding(.top, 8)
            .padding(.bottom, 9)
            .background {
                if outgoing {
                    shape.fill(Palette.bubbleOutgoing)
                } else {
                    shape.fill(Palette.bubbleIncoming).overlay(shape.strokeBorder(Palette.bubbleIncomingBorder, lineWidth: 1))
                }
            }
            .contextMenu {
                Button(app.strings["copy"]) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(row.body, forType: .string)
                }
            }
    }

    /// The first letter that has a direction decides how a message lays out.
    private func firstStrong(_ s: String) -> String {
        for ch in s where ch.isLetter { return String(ch) }
        return ""
    }
}

// MARK: - Attachments

struct AttachmentView: View {
    let attachment: AttachmentInfo
    let outgoing: Bool
    @Environment(AppModel.self) private var app
    @State private var image: NSImage?

    var body: some View {
        Group {
            if attachment.isImage {
                photo
            } else if attachment.isAudio {
                AudioPlayerView(attachment: attachment, outgoing: outgoing)
            } else {
                file
            }
        }
        .contextMenu {
            Button(app.strings["openFile"]) { open() }
            Button(app.strings["save"] + "…") { Task { await AttachmentStore.shared.save(attachment) } }
        }
    }

    private var photo: some View {
        let size = fit(image?.size)
        return Button(action: open) {
            ZStack {
                RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Palette.elevated)
                if let image {
                    Image(nsImage: image).resizable().scaledToFill()
                } else {
                    Image(systemName: "photo").font(.system(size: 22)).foregroundStyle(Palette.text3)
                }
            }
            .frame(width: size.width, height: size.height)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Palette.bubbleIncomingBorder, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .task(id: attachment.id) {
            if let cached = AttachmentStore.shared.cachedImage(attachment.id) { image = cached; return }
            image = await AttachmentStore.shared.image(attachment.id)
        }
    }

    /// A fixed box in the photo's own proportions, at most 320 either way.
    private func fit(_ s: CGSize?) -> CGSize {
        guard let s, s.width > 0, s.height > 0 else { return CGSize(width: 240, height: 180) }
        let scale = min(1, min(320 / s.width, 320 / s.height))
        return CGSize(width: max(120, (s.width * scale).rounded()), height: max(90, (s.height * scale).rounded()))
    }

    private var file: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                Image(systemName: attachment.systemImage)
                    .font(.system(size: 17))
                    .foregroundStyle(outgoing ? Color.white : Palette.brand)
                    .frame(width: 42, height: 42)
                    .background(outgoing ? Color.white.opacity(0.2) : Palette.brandSoft, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(attachment.fileName).appFont(12.5, .semibold).lineLimit(1).truncationMode(.middle)
                    if !attachment.sizeText.isEmpty { Text(attachment.sizeText).appFont(11).opacity(0.7) }
                }
                Spacer(minLength: 4)
                Image(systemName: "arrow.down.circle").font(.system(size: 15))
            }
            .foregroundStyle(outgoing ? Color.white : Palette.text)
            .padding(10)
            .frame(width: 272)
            .background {
                let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
                if outgoing { shape.fill(Palette.bubbleOutgoing) } else { shape.fill(Palette.bubbleIncoming).overlay(shape.strokeBorder(Palette.bubbleIncomingBorder, lineWidth: 1)) }
            }
        }
        .buttonStyle(.plain)
    }

    private func open() {
        Task {
            do { try await AttachmentStore.shared.open(attachment) } catch { Log.error("open attachment", error) }
        }
    }
}

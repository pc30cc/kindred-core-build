import SwiftUI

/// Which sheet the conversation menu opened.
enum ConversationSheet: String, Identifiable {
    case transfer, tags, notes, report
    var id: String { rawValue }
}

/// The three-line menu in the chat header.
///
/// Everything an operator does to a conversation rather than in it: who owns
/// it, what state it is in, how it is labelled, what the team should know
/// about it, asking the visitor onto a call when the plan allows, and
/// what is done about a sender: spam, a block, a report.
///
/// The call entries are gated the same way `SidebarCallCard` gates its
/// buttons, down to reading "not explicitly false" as allowed. A button the
/// server would answer with `plan_forbidden` is never drawn.
struct ConversationMenu: View {
    @Bindable var model: ConversationActionsModel
    let channels: CallChannels
    let language: Language
    @Binding var sheet: ConversationSheet?
    let onStatus: (ConversationStatus) -> Void
    let onPriority: (ConversationPriority) -> Void
    let onInvite: (CallChannel) -> Void
    /// Whether the AI still owns this thread. Take-over is the first row when
    /// it does and absent when it does not — offering to take over a
    /// conversation already in human hands is an action with nothing to do.
    var isAIManaged: Bool = false
    var onTakeOver: () -> Void = {}
    /// Called with what the conversation should become: `true` to mark it as
    /// spam, `false` to take it back out.
    var onSpam: (Bool) -> Void = { _ in }
    /// `true` to block the visitor, `false` to let them back in.
    var onBlock: (Bool) -> Void = { _ in }
    /// A colleague call on (minimised) holds the audio: no visitor call
    /// beside it, as the colleague thread's own call buttons.
    @State private var calls = CallManager.shared

    var body: some View {
        Menu {
            if isAIManaged {
                // Its own section, above everything: an operator opening this
                // menu on an AI thread is usually here to get into it, and
                // that should not be the fifth row down.
                Section {
                    Button {
                        onTakeOver()
                    } label: {
                        Label(Str.takeOver(language), systemImage: "hand.raised.fill")
                    }
                }
            }

            Section {
                Button {
                    sheet = .transfer
                } label: {
                    Label(transferLabel, systemImage: "arrow.left.arrow.right")
                }

                Menu {
                    ForEach(ConversationStatus.selectable, id: \.self) { status in
                        Button {
                            onStatus(status)
                        } label: {
                            // A checkmark rather than a `Picker`: the value
                            // only changes once the server has taken it, and a
                            // picker's binding would claim it already had.
                            CheckedMenuLabel(title: status.title(language), checked: status == model.status)
                        }
                    }
                } label: {
                    Label(
                        "\(Str.changeStatus(language)) · \(model.status.title(language))",
                        systemImage: "circle.lefthalf.filled"
                    )
                }

                Menu {
                    ForEach(ConversationPriority.selectable, id: \.self) { priority in
                        Button {
                            onPriority(priority)
                        } label: {
                            CheckedMenuLabel(title: priority.title(language), checked: priority == model.priority)
                        }
                    }
                } label: {
                    Label(
                        "\(Str.changePriority(language)) · \(model.priority.title(language))",
                        systemImage: "flag"
                    )
                }
            }

            Section {
                Button {
                    sheet = .tags
                } label: {
                    Label(tagsLabel, systemImage: "tag")
                }

                Button {
                    sheet = .notes
                } label: {
                    Label(notesLabel, systemImage: "note.text")
                }
            }

            // Only drawn when the plan grants it. An operator on a plan
            // without calls never learns the buttons exist, which is the
            // behaviour the web sidebar already has.
            if channels.any {
                Section {
                    if channels.voice {
                        Button {
                            onInvite(.audio)
                        } label: {
                            Label(Str.voiceCall(language), systemImage: CallChannel.audio.icon)
                        }
                    }
                    if channels.video {
                        Button {
                            onInvite(.video)
                        } label: {
                            Label(Str.videoCall(language), systemImage: CallChannel.video.icon)
                        }
                    }
                }
                .disabled(calls.isOnCall)
            }

            // Last and on its own, as on the web: what can be done about a
            // sender. Red only while it acts against them; the way back is
            // the safe direction. A block has one way back, not two.
            Section {
                if model.isBlocked {
                    Button {
                        onBlock(false)
                    } label: {
                        Label(Str.unblockVisitor(language), systemImage: "person.crop.circle.badge.checkmark")
                    }
                } else if model.isSpam {
                    Button {
                        onSpam(false)
                    } label: {
                        Label(Str.notSpam(language), systemImage: "tray.and.arrow.up")
                    }
                } else {
                    Button(role: .destructive) {
                        onSpam(true)
                    } label: {
                        Label(Str.markSpam(language), systemImage: "exclamationmark.octagon")
                    }
                }
                if !model.isBlocked {
                    Button(role: .destructive) {
                        onBlock(true)
                    } label: {
                        Label(Str.blockVisitor(language), systemImage: "person.crop.circle.badge.xmark")
                    }
                }
                Button {
                    sheet = .report
                } label: {
                    Label(Str.reportVisitor(language), systemImage: "flag")
                }
            }
        } label: {
            Image(systemName: "line.3.horizontal")
                .font(.system(size: 17, weight: .medium))
                .barBubble()
        }
        .accessibilityLabel(Str.conversationActions(language))
        .accessibilityIdentifier(A11y.conversationMenu)
    }

    /// Menus read better when the current value is part of the row, so the
    /// operator does not have to open a submenu to find out what it is.
    private var transferLabel: String {
        // No "· Unassigned" suffix: a menu row is about 22 characters wide
        // before it hyphenates mid-word, and "nobody owns this" is already
        // what an operator assumes when they go looking for Transfer.
        guard let name = model.assigneeName else { return Str.transferConversation(language) }
        return "\(Str.transferConversation(language)) · \(name)"
    }

    private var tagsLabel: String {
        model.tags.isEmpty
            ? Str.tags(language)
            : "\(Str.tags(language)) · \(model.tags.count)"
    }

    private var notesLabel: String {
        let count = model.notes.value?.count ?? 0
        return count == 0
            ? Str.internalNotes(language)
            : "\(Str.internalNotes(language)) · \(count)"
    }
}

// MARK: - Titles

extension ConversationStatus {
    /// The four the server accepts, in the order the web lists them.
    /// Nothing more to do in it: the chat closes and the list comes back.
    var isOver: Bool { self == .resolved || self == .closed }

    static var selectable: [ConversationStatus] { [.open, .pending, .resolved, .closed] }

    func title(_ language: Language) -> String {
        switch self {
        case .open: Str.filterOpen(language)
        case .pending: Str.statusPending(language)
        case .resolved: Str.filterResolved(language)
        case .closed: Str.statusClosed(language)
        }
    }
}

extension ConversationPriority {
    /// Lowest to highest, the order the web's picker uses.
    static var selectable: [ConversationPriority] { [.low, .normal, .high, .urgent] }

    func title(_ language: Language) -> String {
        switch self {
        case .low: Str.priorityLow(language)
        case .normal: Str.priorityNormal(language)
        case .high: Str.priorityHigh(language)
        case .urgent: Str.priorityUrgent(language)
        }
    }
}

/// A menu row with a checkmark when it is the current choice. The other rows
/// carry no image at all: an empty symbol name is not "no image" to SwiftUI,
/// which looks it up and logs "No symbol named '' found in system symbol set"
/// for every such row, every time the menu is rebuilt.
private struct CheckedMenuLabel: View {
    let title: String
    let checked: Bool

    var body: some View {
        if checked {
            Label(title, systemImage: "checkmark")
        } else {
            Text(title)
        }
    }
}

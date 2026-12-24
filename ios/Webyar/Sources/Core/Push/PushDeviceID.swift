import Foundation
import OSLog
import Security

/// The id this phone registers for push under: one row per phone, surviving
/// token rotation.
///
/// It belongs to the phone, not to the account's data. `UserDefaults`, where it
/// used to be, travels to a new iPhone with a backup or a direct transfer, and
/// then two phones answered to one row: whichever registered last got the
/// banners and the rings, and signing out of either silenced both. The
/// Keychain, `ThisDeviceOnly`, is where the session token already is, for the
/// same reason.
///
/// An id found in `UserDefaults` is never taken over, since nothing says which
/// phone made it: this one may have come from another phone's backup. A phone
/// without one of its own gets a fresh id, and the server moves its addresses
/// over from the old row (`registerDevice` in server/services/push/devices.ts).
struct PushDeviceID {
    enum Stored: Equatable {
        case id(String)
        case absent
        /// The Keychain could not be read: a phone restarted and not yet
        /// unlocked, when a VoIP push may already have launched the app.
        case unreadable
    }

    private let read: () -> Stored
    private let write: (String) -> Bool
    private var settled: String?
    /// This launch's id until the phone's own is known, or for good where the
    /// Keychain refuses to keep one (an unsigned build). Never written while
    /// the Keychain is unreadable: the phone may well have an id in it.
    private let fresh = UUID().uuidString

    init(read: @escaping () -> Stored, write: @escaping (String) -> Bool) {
        self.read = read
        self.write = write
    }

    mutating func value() -> String {
        if let settled { return settled }
        switch read() {
        case .id(let id):
            settled = id
            return id
        case .absent:
            if write(fresh) { settled = fresh }
            return fresh
        case .unreadable:
            return fresh
        }
    }
}

extension PushDeviceID {
    private static let log = Logger(subsystem: AppBrand.logSubsystem, category: "keychain")

    /// This phone's id, in the Keychain beside the session token.
    static var keychain: PushDeviceID {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: AppBrand.keychainService,
            kSecAttrAccount as String: "pushDeviceID",
        ]
        return PushDeviceID(
            read: {
                var query = item
                query[kSecReturnData as String] = true
                query[kSecMatchLimit as String] = kSecMatchLimitOne
                var found: CFTypeRef?
                switch SecItemCopyMatching(query as CFDictionary, &found) {
                case errSecSuccess:
                    guard let data = found as? Data, let id = String(data: data, encoding: .utf8), !id.isEmpty
                    else { return .absent }
                    return .id(id)
                case errSecItemNotFound:
                    return .absent
                default:
                    return .unreadable
                }
            },
            write: { id in
                SecItemDelete(item as CFDictionary)
                var new = item
                new[kSecValueData as String] = Data(id.utf8)
                new[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
                let status = SecItemAdd(new as CFDictionary, nil)
                if status != errSecSuccess {
                    log.error("Could not store the push device id (OSStatus \(status)).")
                }
                return status == errSecSuccess
            }
        )
    }
}

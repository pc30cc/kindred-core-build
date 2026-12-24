import Foundation
import XCTest
@testable import Webyar

/// The id a phone registers for push under is the phone's own: kept where no
/// backup carries it, and never taken from one that came with a backup.
final class PushDeviceIDTests: XCTestCase {

    /// A Keychain that can be locked, or refuse to keep anything.
    private final class Vault {
        var stored: String?
        var isLocked = false
        var refuses = false

        var id: PushDeviceID {
            PushDeviceID(
                read: { [self] in isLocked ? .unreadable : stored.map { .id($0) } ?? .absent },
                write: { [self] in
                    guard !isLocked, !refuses else { return false }
                    stored = $0
                    return true
                }
            )
        }
    }

    func testAPhoneKeepsItsIDFromOneLaunchToTheNext() {
        let vault = Vault()
        var first = vault.id
        let id = first.value()
        XCTAssertNotNil(UUID(uuidString: id))
        XCTAssertEqual(first.value(), id)
        var nextLaunch = vault.id
        XCTAssertEqual(nextLaunch.value(), id)
    }

    /// Restored from another phone's backup: `UserDefaults` came along, the
    /// Keychain item did not.
    func testAnIDThatCameWithABackupIsNotThisPhones() {
        UserDefaults.standard.set("the-old-phone", forKey: "push.deviceId")
        defer { UserDefaults.standard.removeObject(forKey: "push.deviceId") }
        let vault = Vault()
        var restored = vault.id
        XCTAssertNotEqual(restored.value(), "the-old-phone")
        XCTAssertEqual(vault.stored, restored.value())
    }

    /// Launched by a ring before the first unlock: the phone's id is still
    /// there once the Keychain opens, and is the one used from then on.
    func testALockedKeychainIsNotAPhoneWithoutAnID() {
        let vault = Vault()
        vault.stored = "this-phone"
        vault.isLocked = true
        var id = vault.id
        XCTAssertNotEqual(id.value(), "this-phone")
        vault.isLocked = false
        XCTAssertEqual(id.value(), "this-phone")
        XCTAssertEqual(vault.stored, "this-phone")
    }

    func testWithoutAKeychainToKeepItInTheIDHoldsForTheLaunch() {
        let vault = Vault()
        vault.refuses = true
        var id = vault.id
        XCTAssertEqual(id.value(), id.value())
    }
}

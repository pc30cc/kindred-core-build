package com.platform.app.core.storage

import androidx.datastore.preferences.core.stringPreferencesKey
import com.platform.app.core.model.MobileAppConfig
import com.platform.app.core.model.Workspace
import com.platform.app.i18n.Language
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/**
 * The choices that must survive a restart.
 *
 * Language and appearance are the operator's, so they are stored. So is the
 * workspace they were in — as a preference, never as the truth: it is kept
 * only while the server's list still has it (a workspace can be left,
 * renamed or suspended between launches), and only for the operator who
 * chose it. Without it, Android ending the app in the background would put
 * an operator of two workspaces back in the first, under the screens they
 * had open in the second.
 */
class Preferences(private val store: SecureStore) {
    private val languageKey = stringPreferencesKey("prefs.language")
    private val appearanceKey = stringPreferencesKey("prefs.appearance")
    private val dynamicColorKey = stringPreferencesKey("prefs.dynamicColor")
    private val appConfigKey = stringPreferencesKey("prefs.appConfig")
    private val workspaceKey = stringPreferencesKey("prefs.workspace")
    private val workspacesKey = stringPreferencesKey("session.workspaces")
    private val pendingSignOutKey = stringPreferencesKey("session.pendingSignOut")
    private val aiConsentKey = stringPreferencesKey("session.aiConsent")
    private val mobileAppLockedKey = stringPreferencesKey("session.mobileAppLocked")
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * Null when the operator has never chosen.
     *
     * Deliberately not defaulted here. The caller decides what "never chosen"
     * means, and on this product it does NOT mean "use the device language" —
     * the web app and the iOS app both keep a chosen language until it is
     * changed, and a Turkish operator on a Persian handset should not get a
     * different app from their colleague on an English one.
     */
    suspend fun language(): Language? = Language.from(store.read(languageKey))

    suspend fun setLanguage(language: Language) {
        store.write(languageKey, language.code)
    }

    suspend fun appearance(): Appearance =
        Appearance.from(store.read(appearanceKey)) ?: Appearance.SYSTEM

    suspend fun setAppearance(appearance: Appearance) {
        store.write(appearanceKey, appearance.key)
    }

    /**
     * Wallpaper colours (Material You) instead of the brand's.
     *
     * Off unless the operator turns it on: this is a white-label product and
     * the default palette is the customer's brand. Only offered where the
     * platform has it (Android 12 and later).
     */
    suspend fun dynamicColor(): Boolean = store.read(dynamicColorKey) == "on"

    suspend fun setDynamicColor(on: Boolean) {
        store.write(dynamicColorKey, if (on) "on" else "off")
    }

    /**
     * The last switches Super Admin sent ([MobileAppConfig]), so a launch
     * without a network keeps honouring them. Platform-wide, nothing about
     * the operator, so it outlives a sign-out. The defaults until one has
     * ever arrived, or if what is stored no longer reads.
     */
    suspend fun appConfig(): MobileAppConfig =
        store.read(appConfigKey)
            ?.let { runCatching { json.decodeFromString(MobileAppConfig.serializer(), it) }.getOrNull() }
            ?: MobileAppConfig.DEFAULT

    suspend fun setAppConfig(config: MobileAppConfig) {
        store.write(appConfigKey, json.encodeToString(MobileAppConfig.serializer(), config))
    }

    /** The workspace [accountId] was last in; null for anyone else. */
    suspend fun workspace(accountId: String): String? =
        store.read(workspaceKey)?.split('|', limit = 2)?.takeIf { it.size == 2 && it[0] == accountId }?.get(1)

    suspend fun setWorkspace(accountId: String, workspaceId: String?) {
        if (workspaceId == null) store.remove(workspaceKey) else store.write(workspaceKey, "$accountId|$workspaceId")
    }

    /**
     * [accountId]'s workspaces as the server last listed them, so a launch
     * opens on the cached inbox before — or without — an answer. Never the
     * truth: the server's list replaces it as soon as it is in. Empty for
     * anyone else, and when nothing readable is stored.
     */
    suspend fun workspaces(accountId: String): List<Workspace> {
        val (account, list) = store.read(workspacesKey)?.split('|', limit = 2)?.takeIf { it.size == 2 } ?: return emptyList()
        if (account != accountId) return emptyList()
        return runCatching { json.decodeFromString(ListSerializer(Workspace.serializer()), list) }.getOrDefault(emptyList())
    }

    /** What [workspaces] answers from now on; empty (or a null account) forgets it. */
    suspend fun setWorkspaces(accountId: String?, workspaces: List<Workspace>) {
        if (accountId == null || workspaces.isEmpty()) {
            store.remove(workspacesKey)
        } else {
            store.write(workspacesKey, "$accountId|${json.encodeToString(ListSerializer(Workspace.serializer()), workspaces)}")
        }
    }

    /**
     * A sign-out whose clean-up has not finished: the account it was for
     * (empty when unknown). Written before the clean-up starts and removed
     * when it is done, so the process ending half-way — the operator swiping
     * the app away on the login screen's way in — is finished at the next
     * launch rather than leaving their notifications and push token behind.
     */
    suspend fun pendingSignOut(): String? = store.read(pendingSignOutKey)

    suspend fun setPendingSignOut(accountId: String?) {
        if (accountId == null) store.remove(pendingSignOutKey) else store.write(pendingSignOutKey, accountId)
    }

    /**
     * Whether [accountId] has agreed, on this phone, to what "Send with AI"
     * sends to the AI service. Kept by the account, so nobody agrees for the
     * next person to sign in; and forgotten when the session ends.
     */
    suspend fun aiConsent(accountId: String): Boolean = store.read(aiConsentKey) == accountId

    suspend fun setAiConsent(accountId: String?) {
        if (accountId == null) store.remove(aiConsentKey) else store.write(aiConsentKey, accountId)
    }

    /**
     * The workspaces of [accountId] whose plans this phone last read with the
     * mobile app off (docs/operations/MOBILE_APP_PLAN.md) — for what arrives
     * without the screens: a ring, a notification's tap that launches the
     * app. Empty for anyone else, and when nothing is stored: nothing is
     * locked until a plan has said so.
     */
    suspend fun mobileAppLocked(accountId: String): Set<String> {
        val raw = store.read(mobileAppLockedKey) ?: return emptySet()
        val (account, list) = raw.split('|', limit = 2).takeIf { it.size == 2 }?.let { it[0] to it[1] } ?: return emptySet()
        if (account != accountId) return emptySet()
        return list.split(',').filter { it.isNotBlank() }.toSet()
    }

    /** What [mobileAppLocked] answers from now on; empty (or a null account) forgets it. */
    suspend fun setMobileAppLocked(accountId: String?, workspaceIds: Set<String>) {
        if (accountId == null || workspaceIds.isEmpty()) {
            store.remove(mobileAppLockedKey)
        } else {
            store.write(mobileAppLockedKey, "$accountId|${workspaceIds.sorted().joinToString(",")}")
        }
    }
}

/**
 * Light, dark, or whatever the phone is doing.
 *
 * SYSTEM is the default and the one most people keep. The other two exist
 * because an operator on a bright forecourt and an operator on a night shift
 * want opposite things, and neither wants to change a system setting to get
 * it.
 */
enum class Appearance(val key: String) {
    SYSTEM("system"),
    LIGHT("light"),
    DARK("dark");

    companion object {
        fun from(key: String?): Appearance? = entries.firstOrNull { it.key == key }
    }
}

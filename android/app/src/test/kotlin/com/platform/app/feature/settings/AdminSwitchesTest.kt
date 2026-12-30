package com.platform.app.feature.settings

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import com.platform.app.core.model.MobileAppConfig
import com.platform.app.core.model.Promotions
import com.platform.app.core.storage.Appearance
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.ui.A11y
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Super Admin → Mobile App → Android, as the operator's phone experiences it.
 *
 * Each switch is a promise made on the web — "operators will not see
 * Storage", "the name cannot be changed from the phone" — and the only place
 * it is kept is here, so each is checked by what is and is not on screen.
 */
@RunWith(RobolectricTestRunner::class)
// Tall enough for every section to compose: a `LazyColumn` in a phone-sized
// window never builds what is below the fold, and every "is not there"
// assertion would pass without testing anything.
@Config(sdk = [34], qualifiers = "w420dp-h3000dp")
class AdminSwitchesTest {

    @get:Rule val compose = createComposeRule()

    private val en = Language.EN

    private fun settings(
        showNotifications: Boolean = true,
        showSecurity: Boolean = true,
        onClearCache: (() -> Unit)? = {},
    ) = compose.setContent {
        SettingsScreen(
            language = en,
            appearance = Appearance.SYSTEM,
            account = AccountHeader("Sara Karimi", "operator@example.org", null),
            workspaces = emptyList(),
            selectedWorkspace = null,
            planName = null,
            availability = AvailabilityState.Loading,
            availabilitySaveFailed = false,
            appVersion = "1.0 (1)",
            onOpenProfile = {},
            onOpenSecurity = {},
            onOpenNotifications = {},
            onSelectWorkspace = {},
            onSelectLanguage = {},
            onSelectAppearance = {},
            onSetForceOffline = {},
            onSetAvailableWhenUsingApp = {},
            onSetScheduleEnabled = {},
            onSignOut = {},
            onClearCache = onClearCache,
            showNotifications = showNotifications,
            showSecurity = showSecurity,
        )
    }

    // MARK: - Settings

    @Test
    fun `every section is there by default`() {
        settings()
        compose.onNodeWithTag(A11y.SETTINGS_NOTIFICATIONS).assertIsDisplayed()
        compose.onNodeWithTag(A11y.SETTINGS_SECURITY).assertIsDisplayed()
        compose.onNodeWithTag(A11y.SETTINGS_STORAGE).assertIsDisplayed()
    }

    /** Google Play requires it, so no switch takes it out. */
    @Test
    fun `Delete account stays whatever is hidden`() {
        settings(showNotifications = false, showSecurity = false, onClearCache = null)
        compose.onNodeWithTag(A11y.SETTINGS_DELETE_ACCOUNT).assertIsDisplayed()
    }

    /** The route passes no Clear Cache when Super Admin hides Storage. */
    @Test
    fun `Storage hidden takes the whole section out`() {
        settings(onClearCache = null)
        compose.onNodeWithTag(A11y.SETTINGS_STORAGE).assertDoesNotExist()
        compose.onNodeWithText(StrAndroid.storage(en)).assertDoesNotExist()
    }

    @Test
    fun `Security hidden leaves Notifications on its own`() {
        settings(showSecurity = false)
        compose.onNodeWithTag(A11y.SETTINGS_SECURITY).assertDoesNotExist()
        compose.onNodeWithTag(A11y.SETTINGS_NOTIFICATIONS).assertIsDisplayed()
    }

    @Test
    fun `Notifications hidden leaves Security under its own name`() {
        settings(showNotifications = false)
        compose.onNodeWithTag(A11y.SETTINGS_NOTIFICATIONS).assertDoesNotExist()
        compose.onNodeWithTag(A11y.SETTINGS_SECURITY).assertIsDisplayed()
        // The header is named for what is left, not for what was taken out.
        compose.onNodeWithText(Str.notifications(en)).assertDoesNotExist()
    }

    /** No About section: just under the last row, the name and the version under it. */
    @Test
    fun `the foot of Settings is the name, then the version`() {
        settings()
        compose.onNodeWithText(Str.about(en)).assertDoesNotExist()
        compose.onNodeWithTag(A11y.SETTINGS_LIST).performScrollToNode(hasTestTag(A11y.SETTINGS_VERSION))
        compose.onNodeWithTag(A11y.BRAND_FOOTER).assertIsDisplayed()
        compose.onNodeWithText("${Str.version(en)} 1.0 (1)").assertIsDisplayed()
        val name = compose.onNodeWithTag(A11y.BRAND_FOOTER).fetchSemanticsNode().boundsInRoot
        val version = compose.onNodeWithTag(A11y.SETTINGS_VERSION).fetchSemanticsNode().boundsInRoot
        assertTrue("the version sits under the name", version.top >= name.bottom)
        // No website any more.
        compose.onNodeWithText("example.net").assertDoesNotExist()
    }

    // MARK: - Profile

    private fun profile(
        phone: String = "",
        nameEditable: Boolean = false,
        phoneEditable: Boolean = false,
        photoEditable: Boolean = true,
        loaded: Boolean = true,
        loadError: String? = null,
        onRetryLoad: () -> Unit = {},
    ) = compose.setContent {
        ProfileScreen(
            language = en,
            firstName = "Sara",
            lastName = "Karimi",
            email = "operator@example.org",
            phone = phone,
            avatarUrl = null,
            busy = false,
            error = null,
            onFirstNameChange = {},
            onLastNameChange = {},
            onPhoneChange = {},
            onPickAvatar = {},
            onRemoveAvatar = {},
            onSave = {},
            nameEditable = nameEditable,
            phoneEditable = phoneEditable,
            photoEditable = photoEditable,
            loaded = loaded,
            loadError = loadError,
            onRetryLoad = onRetryLoad,
        )
    }

    /** The default: the name is a fact, not a field. */
    @Test
    fun `a locked name is shown and cannot be edited`() {
        profile()
        compose.onNodeWithTag(A11y.PROFILE_NAME).assertIsDisplayed()
        compose.onNodeWithText("Sara Karimi").assertIsDisplayed()
        compose.onNodeWithTag(A11y.PROFILE_FIRST_NAME).assertDoesNotExist()
    }

    @Test
    fun `an editable name is a field again`() {
        profile(nameEditable = true)
        compose.onNodeWithTag(A11y.PROFILE_FIRST_NAME).assertIsDisplayed()
        compose.onNodeWithTag(A11y.PROFILE_NAME).assertDoesNotExist()
    }

    @Test
    fun `a phone number on file is shown`() {
        profile(phone = "+989121234567")
        compose.onNodeWithTag(A11y.PROFILE_PHONE).assertIsDisplayed()
        compose.onNodeWithText("+989121234567").assertIsDisplayed()
    }

    @Test
    fun `no phone number means no phone row`() {
        profile(phone = "")
        compose.onNodeWithTag(A11y.PROFILE_PHONE).assertDoesNotExist()
        compose.onNodeWithTag(A11y.PROFILE_PHONE_FIELD).assertDoesNotExist()
        compose.onNodeWithText(Str.phoneLabel(en)).assertDoesNotExist()
    }

    /** Allowed to change it, the operator can also add one they never had. */
    @Test
    fun `an editable phone is a field even when empty`() {
        profile(phone = "", phoneEditable = true)
        compose.onNodeWithTag(A11y.PROFILE_PHONE_FIELD).assertIsDisplayed()
    }

    @Test
    fun `nothing editable means no Save button`() {
        profile(phone = "+989121234567")
        compose.onNodeWithText(Str.save(en)).assertDoesNotExist()
    }

    @Test
    fun `Save waits for the account to be read`() {
        profile(phoneEditable = true, loaded = false)
        compose.onNodeWithText(Str.save(en)).assertIsNotEnabled()
        compose.onNodeWithTag(A11y.PROFILE_RETRY).assertDoesNotExist()
    }

    @Test
    fun `with the account read, Save is ready`() {
        profile(phoneEditable = true)
        compose.onNodeWithText(Str.save(en)).assertIsEnabled()
    }

    @Test
    fun `an account that could not be read offers a retry`() {
        var retries = 0
        profile(nameEditable = true, loaded = false, loadError = "No connection", onRetryLoad = { retries++ })
        compose.onNodeWithText("No connection").assertIsDisplayed()
        compose.onNodeWithTag(A11y.PROFILE_RETRY).performClick()
        assertEquals(1, retries)
        compose.onNodeWithText(Str.save(en)).assertIsNotEnabled()
    }

    @Test
    fun `photo locked hides the photo buttons`() {
        profile(photoEditable = false)
        compose.onNodeWithText(Str.changePhoto(en)).assertDoesNotExist()
    }

    // MARK: - What the server sends

    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

    /** `GET /api/mobile-app/config?platform=android`, as the route writes it. */
    @Test
    fun `the config decodes from the server's own keys`() {
        val config = json.decodeFromString(
            MobileAppConfig.serializer(),
            """
            {"platform":"android","showStorage":false,"showSecurity":true,
             "showNotificationSettings":false,"allowWallpaperColors":false,
             "profileNameEditable":true,"profilePhoneEditable":true,"profilePhotoEditable":false}
            """.trimIndent(),
        )
        assertFalse(config.showStorage)
        assertFalse(config.showNotificationSettings)
        assertFalse(config.allowWallpaperColors)
        assertTrue(config.profileNameEditable)
        assertTrue(config.profilePhoneEditable)
        assertFalse(config.profilePhotoEditable)
    }

    /** An older server that sends nothing gets the defaults, name locked. */
    @Test
    fun `a missing key takes its default`() {
        val config = json.decodeFromString(MobileAppConfig.serializer(), """{"platform":"android"}""")
        assertEquals(MobileAppConfig.DEFAULT, config)
        assertTrue(config.showStorage)
        assertFalse(config.profileNameEditable)
    }

    /**
     * `GET /api/mobile-app/promotions`, as `server/routes/mobilePromotions.ts`
     * writes it. The keys are camelCase: a model reading snake_case decodes
     * without a complaint and drops the button, the picture and the caps.
     */
    @Test
    fun `promotions decode from the server's own keys`() {
        val promotions = json.decodeFromString(
            Promotions.serializer(),
            """
            {"enabled":true,
             "banner":{"title":"T","body":"B","ctaLabel":"Go","ctaURL":"https://example.org/x","imageURL":"https://cdn/x.png"},
             "fullscreen":null,
             "minIntervalMinutes":360,"maxPerDay":3,"startAfterLaunches":2,
             "externalLinksAllowed":true}
            """.trimIndent(),
        )
        val banner = promotions.banner!!
        assertEquals("Go", banner.ctaLabel)
        assertEquals("https://example.org/x", banner.safeLink)
        assertEquals("https://cdn/x.png", banner.imageUrl)
        assertEquals(360, promotions.minIntervalMinutes)
        assertEquals(3, promotions.maxPerDay)
        assertEquals(2, promotions.startAfterLaunches)
    }
}

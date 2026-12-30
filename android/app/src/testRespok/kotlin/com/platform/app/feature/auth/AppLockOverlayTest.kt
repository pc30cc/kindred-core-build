package com.platform.app.feature.auth

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.ui.A11y
import com.platform.app.ui.design.AppTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** RESPOK's lock card, as Google Play may ship it: no website and no way to pay. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppLockOverlayTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun `the card leads to no website, even with a panel origin known`() {
        compose.setContent {
            AppTheme(language = Language.EN, dark = false) {
                AppLockOverlay(
                    language = Language.EN,
                    workspaces = emptyList(),
                    selectedWorkspace = null,
                    panelOrigin = "https://app.respok.app",
                    onSelectWorkspace = {},
                    onSignOut = {},
                )
            }
        }
        compose.onNodeWithText(Str.appLockedTitle(Language.EN)).assertIsDisplayed()
        compose.onNodeWithTag(A11y.APP_LOCK_SIGN_OUT).assertExists()
        compose.onNodeWithTag(A11y.APP_LOCK_OPEN_WEBSITE).assertDoesNotExist()
        compose.onNodeWithText(StrAndroid.appLockedVisitWebsite(Language.EN)).assertDoesNotExist()
    }
}

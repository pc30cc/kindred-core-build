package com.platform.app.feature.settings

import android.content.Context
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import com.platform.app.core.net.AccountDeletion
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import com.platform.app.core.storage.Preferences
import com.platform.app.core.storage.SecureStore
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.i18n.StrManual
import com.platform.app.ui.A11y
import com.platform.app.ui.design.AppTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Deleting one's own account in the app, which Google Play requires of it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w420dp-h1200dp")
class DeleteAccountTest {

    @get:Rule val compose = createComposeRule()

    private val en = Language.EN
    private val asked = mutableListOf<String>()
    private var deleted = 0

    private fun show(answer: () -> AccountDeletion): DeleteAccountViewModel {
        val api = object : ServerApi by SampleApi() {
            override suspend fun deleteAccount(password: String): AccountDeletion {
                asked += password
                return answer()
            }
        }
        val model = DeleteAccountViewModel(api, onDeleted = { deleted++ }) { en }
        compose.setContent {
            val form by model.form.collectAsState()
            AppTheme(language = en) {
                DeleteAccountScreen(en, form, model::setPassword, model::ask, model::delete, model::dismiss, onOpenSupport = {})
            }
        }
        return model
    }

    private fun typeAndConfirm() {
        compose.onNodeWithTag(A11y.DELETE_ACCOUNT_PASSWORD).performTextInput("secret-1")
        compose.onNodeWithTag(A11y.DELETE_ACCOUNT_SUBMIT).performClick()
        assertTrue("nothing is sent before the confirmation", asked.isEmpty())
        compose.onNodeWithTag(A11y.DELETE_ACCOUNT_CONFIRM).performClick()
        compose.waitForIdle()
    }

    @Test
    fun `the password and a confirmation, then it is gone`() {
        val model = show { AccountDeletion.Deleted }
        typeAndConfirm()
        assertEquals(listOf("secret-1"), asked)
        assertEquals(1, deleted)
        assertEquals("", model.form.value.password)
    }

    @Test
    fun `without a password it says what it wants and sends nothing`() {
        val model = show { AccountDeletion.Deleted }
        compose.onNodeWithTag(A11y.DELETE_ACCOUNT_SUBMIT).performClick()
        compose.waitForIdle()
        assertEquals(Str.deleteAccountConfirmPassword(en), model.form.value.error)
        assertFalse(model.form.value.confirming)
        assertTrue(asked.isEmpty())
    }

    @Test
    fun `a wrong password is said as one, and deletes nothing`() {
        show { throw ApiError.Server(400, "Password is incorrect") }
        typeAndConfirm()
        compose.onNodeWithText(Str.deleteAccountWrongPassword(en)).assertIsDisplayed()
        assertEquals(0, deleted)
    }

    @Test
    fun `an owner is told which workspaces, and where to go`() {
        show { AccountDeletion.OwnsWorkspaces(listOf("Acme", "Beta")) }
        typeAndConfirm()
        compose.onNodeWithText(StrManual.deleteAccountOwnsBody(en, "Acme, Beta")).assertIsDisplayed()
        compose.onNodeWithText(StrAndroid.supportChat(en)).assertIsDisplayed()
        compose.onNodeWithTag(A11y.DELETE_ACCOUNT_SUBMIT).assertDoesNotExist()
        assertEquals(0, deleted)
    }

    /** "Send with AI" is agreed to by one person on one phone, not by the phone. */
    @Test
    fun `consent to the AI is its own account's`() = runBlocking {
        val prefs = Preferences(SecureStore(ApplicationProvider.getApplicationContext<Context>()))
        prefs.setAiConsent(null)
        assertFalse(prefs.aiConsent("u-1"))
        prefs.setAiConsent("u-1")
        assertTrue(prefs.aiConsent("u-1"))
        assertFalse(prefs.aiConsent("u-2"))
        prefs.setAiConsent(null)
        assertFalse(prefs.aiConsent("u-1"))
    }
}

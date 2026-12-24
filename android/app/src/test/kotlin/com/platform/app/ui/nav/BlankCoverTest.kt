package com.platform.app.ui.nav

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The page over a waiting ring on a locked phone: the app under it is out of reach, not only out of sight. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BlankCoverTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun `while covered, what is under it cannot be touched or read out`() {
        var covered by mutableStateOf(true)
        var opened = 0
        compose.setContent {
            BlankCover(covered) { Text("Sara", Modifier.fillMaxSize().clickable { opened++ }) }
        }

        compose.onNodeWithText("Sara").assertDoesNotExist()
        compose.onRoot().performTouchInput { click(center) }
        assertEquals(0, opened)

        covered = false
        compose.onNodeWithText("Sara").assertExists()
        compose.onRoot().performTouchInput { click(center) }
        assertEquals(1, opened)
    }
}

package com.atonal440.alongside

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import com.atonal440.alongside.data.SampleData
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.ui.screens.TagsScreen
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class TagsScreenTest {
    @get:Rule val rule = createComposeRule()
    private val saved = mutableListOf<Pair<String?, String>>()
    private val deleted = mutableListOf<String>()

    @Before fun show() = rule.setContent {
        AlongsideTheme(darkTheme = false, expressive = true) {
            TagsScreen(Board(SampleData.workspace()), onShow = {}, onSave = { id, title -> saved += id to title }, onDelete = { deleted += it }, onClose = {})
        }
    }

    @Test fun `a new tag is added, and a name in use is refused`() {
        rule.onNode(hasSetTextAction()).performTextInput("Errand")
        rule.onNodeWithText("Add").assertIsNotEnabled()
        rule.onNodeWithText("There is already a tag named errand.").assertExists()
        rule.onNode(hasSetTextAction()).performTextInput("s @home")
        rule.onNodeWithText("Add").performClick()
        assertEquals(listOf(null to "Errands @home"), saved.map { it.first to it.second })
    }

    @Test fun `deleting says what the tag comes off first`() {
        rule.onNodeWithContentDescription("Delete errand").performClick()
        rule.onNodeWithText("It comes off 2 tasks, which stay.", substring = true).assertExists()
        assertEquals(emptyList<String>(), deleted)
        rule.onNodeWithText("Delete it").performClick()
        assertEquals(listOf("g_errand"), deleted)
    }
}

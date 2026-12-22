package com.atonal440.alongside

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import com.atonal440.alongside.data.SampleData
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.TaskEditDraft
import com.atonal440.alongside.ui.screens.EditSession
import com.atonal440.alongside.ui.screens.EditTaskOverlay
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class EditTaskOverlayTest {
    @get:Rule val rule = createComposeRule()

    private val workspace: Workspace = SampleData.workspace()
    private val task = workspace.task("t_tax")!!
    private var board by mutableStateOf(Board(workspace))
    private var session by mutableStateOf<EditSession?>(EditSession(task, null))
    private val saved = mutableListOf<TaskEditDraft>()

    private fun show() = rule.setContent {
        AlongsideTheme(darkTheme = false, expressive = true) {
            EditTaskOverlay(session, board, onSave = { _, _, draft -> saved += draft }, onCreateProject = { "p_new" }, onDismiss = { session = null })
        }
    }

    private fun typeTitle(from: String, to: String) =
        rule.onNode(hasSetTextAction() and hasText(from)).performTextReplacement(to)

    @Test
    fun `the draft stays up when a sync removes the task, and cannot be saved`() {
        show()
        typeTitle(task.title, "Half a thought")
        rule.onNodeWithText("Save").assertIsEnabled()

        board = Board(workspace.copy(tasks = workspace.tasks.filterNot { it.id == task.id }))
        rule.waitForIdle()

        rule.onNode(hasSetTextAction() and hasText("Half a thought")).assertIsDisplayed()
        rule.onNodeWithText("This task no longer exists", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Save").assertIsNotEnabled()
    }

    @Test
    fun `saving hands over the draft once and closes`() {
        show()
        typeTitle(task.title, "New title")
        rule.mainClock.autoAdvance = false
        rule.onNodeWithText("Save").performClick()
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(48)
        // The editor is still on screen, sliding away: it must not save again.
        rule.onNodeWithText("Save").assertIsNotEnabled()
        rule.mainClock.autoAdvance = true
        rule.waitForIdle()
        rule.onAllNodesWithText("Save").assertCountEquals(0)
        assertEquals(listOf("New title"), saved.map { it.title })
    }

    @Test
    fun `opening the same task again starts from the stored task`() {
        show()
        typeTitle(task.title, "Dropped")
        rule.onNodeWithContentDescription("Close").performClick()
        rule.onNodeWithText("Discard").performClick()
        session = EditSession(task, null)
        rule.waitForIdle()
        rule.onNode(hasSetTextAction() and hasText(task.title)).assertIsDisplayed()
        rule.onAllNodesWithText("Dropped").assertCountEquals(0)
    }
}

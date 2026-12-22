package com.atonal440.alongside

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.SampleData
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.ui.screens.DetailScreen
import com.atonal440.alongside.ui.screens.ProjectActions
import com.atonal440.alongside.ui.screens.ProjectField
import com.atonal440.alongside.ui.screens.ProjectScreen
import com.atonal440.alongside.ui.screens.ProjectSheet
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class ProjectScreensTest {
    @get:Rule val rule = createComposeRule()

    private val workspace = SampleData.workspace()
    private val calls = mutableListOf<String>()

    private fun show(content: @Composable () -> Unit) = rule.setContent { AlongsideTheme(darkTheme = false, expressive = true) { content() } }

    private fun showProject(id: String) = show {
        ProjectScreen(
            Board(workspace), id,
            ProjectActions(
                onBack = { calls += "back" }, onOpenProject = { calls += "open $it" }, onEdit = { calls += "edit" },
                onAddSubproject = { calls += "sub" }, onMove = { calls += "move $it" }, onArchive = { calls += "archive" },
                onReopen = { calls += "reopen $it" }, onDelete = { calls += "delete" }, onOpenTask = { calls += "task $it" },
                onComplete = {}, onOpenSeries = {},
            ),
        )
    }

    private fun menu(item: String) {
        rule.onNodeWithContentDescription("Project options").performClick()
        rule.onNodeWithText(item).performClick()
    }

    @Test
    fun `archiving asks first`() {
        showProject("p_house")
        menu("Archive")
        assertEquals(emptyList<String>(), calls)
        rule.onNodeWithText("2 subprojects", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Archive").performClick()
        assertEquals(listOf("archive"), calls)
    }

    @Test
    fun `a project with subprojects cannot be deleted, and one without can`() {
        showProject("p_house")
        menu("Delete")
        rule.onNodeWithText("Home can't be deleted yet").assertIsDisplayed()
        rule.onAllNodesWithText("Delete").assertCountEquals(0)
        rule.onNodeWithText("Close").performClick()
        assertEquals(emptyList<String>(), calls)
    }

    @Test
    fun `the first of its siblings only moves down, and the path leads back up`() {
        showProject("p_garden")
        rule.onNodeWithContentDescription("Project options").performClick()
        rule.onAllNodesWithText("Move up").assertCountEquals(0)
        rule.onNodeWithText("Move down").performClick()
        rule.onNodeWithText("Home /").performClick()
        assertEquals(listOf("move 1", "open p_house"), calls)
    }

    @Test
    fun `the picker shows paths, and a new project is chosen as soon as it is named`() {
        var selected by mutableStateOf<String?>("p_garden")
        show { ProjectField(workspace.copy(), selected, onSelect = { selected = it }, onCreateProject = { calls += "create $it"; "p_new" }) }
        rule.onNodeWithText("Home / Garden").performClick()
        rule.onNodeWithText("New project").performScrollTo().performClick()
        rule.onNodeWithText("Create").assertIsNotEnabled()
        rule.onNode(hasSetTextAction()).performTextInput("Errands")
        rule.onNodeWithText("Create").performClick()
        rule.waitForIdle()
        assertEquals("p_new", selected)
        assertEquals(listOf("create Errands"), calls)
    }

    @Test
    fun `the project sheet saves its name and place`() {
        show { ProjectSheet(workspace, null, "p_house", onSave = { title, parent -> calls += "$title in $parent" }, onDismiss = {}) }
        rule.onNodeWithText("Create").assertIsNotEnabled()
        rule.onNode(hasSetTextAction()).performTextInput("Cellar")
        rule.onNodeWithText("Garden").performScrollTo().performClick()
        rule.onNodeWithText("Create").assertIsEnabled().performClick()
        assertEquals(listOf("Cellar in p_garden"), calls)
    }

    @Test
    fun `a parent deleted while the sheet is up cannot be saved into`() {
        var ws by mutableStateOf(workspace)
        show { ProjectSheet(ws, null, "p_music", onSave = { _, _ -> calls += "saved" }, onDismiss = {}) }
        rule.onNode(hasSetTextAction()).performTextInput("Cellar")
        ws = workspace.copy(projects = workspace.projects.filterNot { it.id == "p_music" })
        rule.waitForIdle()
        rule.onNodeWithText("Create").assertIsNotEnabled()
        rule.onNodeWithText("Nothing (top level)").performScrollTo().performClick()
        rule.onNodeWithText("Create").assertIsEnabled()
    }

    @Test
    fun `a task in an archived project takes no new subtasks, but keeps its order editable`() {
        val archived = workspace.copy(projects = workspace.projects.map { if (it.id == "p_alongside") it.copy(status = ProjectStatus.ARCHIVED) else it })
        show {
            DetailScreen(
                board = Board(archived), taskId = "t_duties", onBack = {}, onOpenTask = {}, onComplete = {}, onToggleFocus = {},
                onNap = {}, onWake = {}, onSomeday = {}, onDelete = {},
            )
        }
        rule.onAllNodesWithText("Reorder").assertCountEquals(1)
        rule.onAllNodesWithText("Add").assertCountEquals(0)
    }

    @Test
    fun `subtasks are added one after another and reordered`() {
        show {
            DetailScreen(
                board = Board(workspace), taskId = "t_duties", onBack = {}, onOpenTask = {}, onComplete = {}, onToggleFocus = {},
                onNap = {}, onWake = {}, onSomeday = {}, onDelete = {},
                onAddSubtask = { calls += "add $it" }, onMoveSubtask = { id, by -> calls += "$id $by" },
            )
        }
        val field = rule.onNode(hasSetTextAction())
        field.performScrollTo().performTextInput("Write tests")
        field.performImeAction()
        field.performTextInput("Ship it")
        field.performImeAction()
        rule.onNodeWithText("Reorder").performScrollTo().performClick()
        rule.onNodeWithContentDescription("Move Sketch the routine list up").performScrollTo().performClick()
        assertEquals(listOf("add Write tests", "add Ship it", "t_duties_2 -1"), calls)
    }
}

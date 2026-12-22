package com.atonal440.alongside

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.ui.components.TaskRow
import com.atonal440.alongside.ui.screens.DetailScreen
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class StepCarouselTest {
    @get:Rule val rule = createComposeRule()
    private val calls = mutableListOf<String>()

    private fun task(id: String, title: String, parent: String? = null, position: Double? = null, done: Boolean = false) = Task(
        id = id, title = title, parent_id = parent, position = position, status = if (done) TaskStatus.DONE else TaskStatus.PENDING,
        created_at = "2026-10-01T00:00:00.000Z", updated_at = "2026-10-01T00:00:00.000Z",
    )

    private var ws by mutableStateOf(
        Workspace(
            listOf(
                task("t_trip", "Plan the trip"), task("t_1", "Pick dates", "t_trip", 1.0, done = true), task("t_2", "Book trains", "t_trip", 2.0),
                task("t_3", "Find a room", "t_trip", 3.0), task("t_4", "Pack", "t_trip", 4.0),
            ),
            emptyList(), emptyList(), null,
        ),
    )

    private fun finish(id: String) { ws = ws.copy(tasks = ws.tasks.map { if (it.id == id) it.copy(status = TaskStatus.DONE) else it }) }

    private fun showRow() = rule.setContent {
        AlongsideTheme(darkTheme = false, expressive = true) {
            TaskRow(Board(ws).facts("t_trip")!!, null, onOpen = { calls += "open $it" }, onComplete = { calls += "done $it"; finish(it) })
        }
    }

    private fun showDetail(id: String = "t_trip") = rule.setContent {
        AlongsideTheme(darkTheme = false, expressive = true) {
            DetailScreen(
                Board(ws), id, onBack = {}, onOpenTask = { calls += "open $it" }, onComplete = { calls += "done $it"; finish(it) }, onToggleFocus = {},
                onNap = {}, onWake = {}, onSomeday = {}, onDelete = {},
            )
        }
    }

    @Test fun `the current step has the check, the task has none, and finishing it brings up the next`() {
        showRow()
        rule.onAllNodesWithContentDescription("Complete Plan the trip").assertCountEquals(0)
        rule.onNodeWithText("Step 2 of 4").assertIsDisplayed()
        rule.onNodeWithContentDescription("Complete Book trains").performClick()
        rule.mainClock.advanceTimeBy(2_000)
        rule.waitForIdle()
        assertEquals(listOf("done t_2"), calls)
        rule.onNodeWithContentDescription("Complete Find a room").assertIsDisplayed()
        // Three steps on from the first, so the first is out of sight only if the pager moved.
        rule.onNodeWithText("Pack").assertIsDisplayed()
    }

    @Test fun `a sync does not take someone away from the step they swiped to`() {
        showRow()
        rule.onNodeWithText("Book trains").performTouchInput { swipeLeft() }
        rule.waitForIdle()
        rule.onNodeWithText("Pack").assertIsDisplayed()
        finish("t_2"); finish("t_3")
        rule.waitForIdle()
        rule.onNodeWithText("Find a room").assertIsDisplayed()
    }

    @Test fun `once every step is done the task has its own check`() {
        listOf("t_2", "t_3", "t_4").forEach(::finish)
        showRow()
        rule.onNodeWithContentDescription("Complete Plan the trip").performClick()
        rule.mainClock.advanceTimeBy(1_000)
        rule.waitForIdle()
        assertEquals(listOf("done t_trip"), calls)
    }

    @Test fun `a step with unfinished steps of its own is opened, not finished`() {
        ws = ws.copy(tasks = ws.tasks + task("t_2a", "Compare fares", "t_2", 1.0))
        showRow()
        rule.onAllNodesWithContentDescription("Complete Book trains").assertCountEquals(0)
        rule.onNodeWithContentDescription("0 of 1 steps done", useUnmergedTree = true).assertExists()
        rule.onNodeWithText("Book trains").performClick()
        assertEquals(listOf("open t_2"), calls)
    }

    @Test fun `the button in detail finishes the current step`() {
        showDetail()
        rule.onNodeWithContentDescription("1 of 4 steps done").assertIsDisplayed()
        rule.onNodeWithText("Step 2 done").performClick()
        assertEquals(listOf("done t_2"), calls)
    }

    @Test fun `a double tap in detail finishes one step`() {
        showDetail()
        rule.mainClock.autoAdvance = false
        rule.onNodeWithText("Step 2 done").performClick()
        rule.mainClock.advanceTimeBy(100)
        rule.onNodeWithText("Step 3 done").performClick()
        assertEquals(listOf("done t_2"), calls)
        rule.mainClock.advanceTimeBy(1_000)
        rule.onNodeWithText("Step 3 done").performClick()
        assertEquals(listOf("done t_2", "done t_3"), calls)
    }

    @Test fun `a second change while it is moving is followed too`() {
        showRow()
        rule.mainClock.autoAdvance = false
        finish("t_2")
        rule.mainClock.advanceTimeBy(80)
        finish("t_3")
        rule.mainClock.advanceTimeBy(3_000)
        rule.mainClock.autoAdvance = true
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Complete Pack").assertIsDisplayed()
        rule.onAllNodesWithText("Step 2 of 4").assertCountEquals(0)
    }

    @Test fun `a row that comes back into view shows the step that is current by then`() {
        val restorer = StateRestorationTester(rule)
        restorer.setContent {
            AlongsideTheme(darkTheme = false, expressive = true) { TaskRow(Board(ws).facts("t_trip")!!, null, onOpen = {}, onComplete = {}) }
        }
        rule.waitForIdle()
        rule.mainClock.autoAdvance = false
        finish("t_2")
        restorer.emulateSavedInstanceStateRestore()
        rule.mainClock.autoAdvance = true
        rule.waitForIdle()
        rule.onNodeWithContentDescription("Complete Find a room").assertIsDisplayed()
        rule.onNodeWithText("Pack").assertIsDisplayed()
    }

    @Test fun `the button in detail opens a step that has steps left`() {
        ws = ws.copy(tasks = ws.tasks + task("t_2a", "Compare fares", "t_2", 1.0))
        showDetail()
        rule.onNodeWithText("Open step 2").performClick()
        assertEquals(listOf("open t_2"), calls)
    }

    @Test fun `a finished task has no current step, whatever its steps are`() {
        finish("t_trip")
        assertNull(Board(ws).facts("t_trip")!!.currentStep)
    }
}

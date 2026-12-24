package com.atonal440.alongside

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.domain.NEXT_UNKNOWN
import com.atonal440.alongside.ui.screens.NextOccurrence
import com.atonal440.alongside.ui.screens.SkipDialog
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class SkipScreensTest {
    @get:Rule val rule = createComposeRule()
    private val water = Duty(id = "d_water1", title = "Water", rrule = "FREQ=DAILY", dtstart = "2090-01-02T12:00:00Z", next_occurrence_at = "2090-01-02T12:00:00Z")

    @Test fun `skipping waits for the server to say what is next, and can be taken back`() {
        var duty by mutableStateOf(water)
        val moved = mutableListOf<Triple<String?, String, String?>>()
        rule.setContent {
            AlongsideTheme(darkTheme = false, expressive = true) {
                NextOccurrence(duty, onNext = { from, notBefore, next -> moved += Triple(from, notBefore, next); duty = duty.copy(next_occurrence_at = next) }, onStartEarly = {})
            }
        }
        rule.onNodeWithText("Skip this one").performClick()
        rule.onNodeWithText(NEXT_UNKNOWN).assertExists()
        rule.onNodeWithText("Skip this one").assertDoesNotExist()
        rule.onNodeWithText("Undo").performClick()
        rule.onNodeWithText("Skip this one").assertExists()
        rule.onNodeWithText("Undo").assertDoesNotExist()
        assertEquals(listOf(Triple("2090-01-02T12:00:00Z", "2090-01-02T12:01:00Z", null), Triple(null, "2090-01-02T12:00:00Z", "2090-01-02T12:00:00Z")), moved)
    }

    @Test fun `only a running series can be done early`() {
        var duty by mutableStateOf(water)
        val started = mutableListOf<String>()
        rule.setContent { AlongsideTheme(darkTheme = false, expressive = true) { NextOccurrence(duty, onNext = { _, _, _ -> }, onStartEarly = { started += it }) } }
        rule.onNodeWithText("Do it early").performClick()
        assertEquals(listOf("2090-01-02T12:00:00Z"), started)
        duty = water.copy(status = DutyStatus.PAUSED)
        rule.onNodeWithText("Do it early").assertDoesNotExist()
        rule.onNodeWithText("Skip this one").assertExists()
    }

    @Test fun `a task with steps done can be finished as it is`() {
        val task = Task(id = "t_1", title = "Water")
        val skipped = mutableListOf<Boolean>()
        rule.setContent {
            AlongsideTheme(darkTheme = false, expressive = true) {
                SkipDialog(task, listOf(task, Task(id = "t_2", title = "Fill the can", parent_id = "t_1", status = TaskStatus.DONE)), onSkip = { skipped += it }, onDismiss = {})
            }
        }
        rule.onNodeWithText("Finish as it is").performClick()
        assertEquals(listOf(true), skipped)
    }
}

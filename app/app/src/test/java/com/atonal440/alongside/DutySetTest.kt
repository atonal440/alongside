package com.atonal440.alongside

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.writeSteps
import com.atonal440.alongside.data.ai.ModelFields
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.QuickAddParser
import com.atonal440.alongside.domain.Rhythm
import com.atonal440.alongside.domain.SeriesDraft
import com.atonal440.alongside.domain.buildSeriesIntents
import com.atonal440.alongside.domain.repeatDraft
import com.atonal440.alongside.domain.awaitsSteps
import com.atonal440.alongside.domain.setDue
import com.atonal440.alongside.domain.setDueLabel
import com.atonal440.alongside.domain.setSummary
import com.atonal440.alongside.domain.stepsForSeries
import com.atonal440.alongside.domain.stepsProblem
import com.atonal440.alongside.ui.screens.StepsEditor
import com.atonal440.alongside.ui.screens.UseSteps
import com.atonal440.alongside.ui.theme.AlongsideTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.LocalDate
import java.time.LocalDateTime

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class DutySetTest {
    @get:Rule val rule = createComposeRule()

    // Monday evenings in Los Angeles, which are Tuesdays in UTC.
    private val meeting = Duty(id = "d_meet01", title = "Meeting", rrule = "FREQ=WEEKLY", dtstart = "2027-01-12T02:00:00Z", timezone = "America/Los_Angeles", last_spawned_at = "2027-01-12T02:00:00Z")
    private val listed = listOf(DutyStep("Agenda", estimateMinutes = 30, dayOffset = -4), DutyStep("Notes", dayOffset = 2), DutyStep("Some day"))
    private val made = Task(id = "t_meet01", title = "Meeting", duty_id = "d_meet01", occurrence_at = "2027-01-12T02:00:00Z", due_date = "2027-01-13T12:00:00Z", due_all_day = true)
    private val steps = listOf(
        Task(id = "t_step01", title = "Agenda", parent_id = "t_meet01", position = 1.0, due_date = "2027-01-07T12:00:00Z", due_all_day = true, estimate_minutes = 30),
        Task(id = "t_step02", title = "Notes", parent_id = "t_meet01", position = 2.0, due_date = "2027-01-13T12:00:00Z", due_all_day = true),
        Task(id = "t_step03", title = "Some day", parent_id = "t_meet01", position = 3.0),
    )

    @Test fun `a set is due with its last step, on the series' own calendar`() {
        assertEquals("2027-01-12T02:00:00Z", setDue(meeting, "2027-01-12T02:00:00Z").dueDate)
        val due = setDue(meeting.copy(steps = writeSteps(listed)), "2027-01-12T02:00:00Z")
        assertEquals("2027-01-13T12:00:00Z", due.dueDate)
        assertTrue(due.allDay)
    }

    @Test fun `a task's steps are offered to its series when they differ, counted from the occurrence`() {
        assertEquals(listed, stepsForSeries(made, Workspace(listOf(made) + steps, duties = listOf(meeting)))?.second)
        assertNull(stepsForSeries(made, Workspace(listOf(made) + steps, duties = listOf(meeting.copy(steps = writeSteps(listed))))))
        // Made here and not yet on the server, which will add the series' own steps.
        assertNull(stepsForSeries(made, Workspace(listOf(made) + steps, duties = listOf(meeting.copy(last_spawned_at = null)))))
        assertNull(stepsForSeries(made, Workspace(listOf(made), duties = listOf(meeting))))
    }

    @Test fun `making a task repeat starts after it and keeps its steps`() {
        val task = Task(id = "t_meet01", title = "Meeting", due_date = "2090-01-31T12:00:00Z", due_all_day = true)
        val step = Task(id = "t_step01", title = "Agenda", parent_id = "t_meet01", due_date = "2090-01-27T12:00:00Z", due_all_day = true)
        val draft = repeatDraft(task, Workspace(listOf(task, step)))
        assertEquals(LocalDate.of(2090, 2, 7), draft.date)
        assertEquals(listOf(DutyStep("Agenda", dayOffset = -4)), draft.steps)
        // February has no 31st, and the rule skips it.
        assertEquals(LocalDate.of(2090, 3, 31), draft.withRhythm(Rhythm.MONTH).date)
        assertFalse(draft.repeatsItself)
        assertTrue(draft.withDate(LocalDate.of(2090, 1, 31)).repeatsItself)
        assertEquals("FREQ=WEEKLY;INTERVAL=2", draft.withRhythm(Rhythm.TWO_WEEKS).recurrence)
    }

    @Test fun `a phrase changes a repeat made from a task without losing what came from it`() {
        val task = Task(id = "t_bill01", title = "Pay the bill", notes = "Account in the blue folder", due_date = "2090-01-05T12:00:00Z", due_all_day = true)
        val draft = repeatDraft(task, Workspace(listOf(task)))
        val quarterly = draft.applyParsed(QuickAddParser.parse("every 3 months", LocalDateTime.now()))
        assertEquals("FREQ=MONTHLY;INTERVAL=3", quarterly.recurrence)
        assertEquals(LocalDate.of(2090, 4, 5), quarterly.date)
        val tomorrow = Clock.today().plusDays(1)
        assertEquals(tomorrow, draft.applyParsed(QuickAddParser.parse("every 2 weeks starting tomorrow", LocalDateTime.now())).date)
        assertEquals("Pay the bill", quarterly.title)
        val read = quarterly.applyModel(ModelFields("Pay it", null, false), quarterly.title, quarterly.notes, quarterly.plan)
        assertEquals("Account in the blue folder", read.notes)
    }

    @Test fun `a late task repeats from today at the earliest, in step`() {
        assertEquals(Clock.today().plusDays(6), Rhythm.WEEK.after(Clock.today().minusDays(15)))
        assertEquals(Clock.today(), Rhythm.DAY.after(Clock.today().minusDays(15)))
    }

    @Test fun `a task made early waits for its steps, and says when it is really due`() {
        val series = meeting.copy(steps = writeSteps(listed), last_spawned_at = null)
        assertTrue(awaitsSteps(made, Workspace(listOf(made), duties = listOf(series))))
        assertFalse(awaitsSteps(made, Workspace(listOf(made), duties = listOf(series.copy(last_spawned_at = made.occurrence_at)))))
        assertFalse(awaitsSteps(made, Workspace(listOf(made), duties = listOf(series.copy(steps = "[]")))))
        assertTrue(setDueLabel(series, "2027-01-12T02:00:00Z").contains("13"))
    }

    @Test fun `an edit sends steps only when they changed`() {
        val duty = meeting.copy(steps = writeSteps(listed), lead_days = 2)
        val initial = SeriesDraft.from(duty, Workspace())
        val renamed = buildSeriesIntents(duty, initial, initial.copy(title = "Board"), emptyList<Tag>()).single() as Intent.SetDutyContent
        assertNull(renamed.steps)
        assertNull(renamed.leadDays)
        val cleared = buildSeriesIntents(duty, initial, initial.copy(steps = emptyList(), leadDays = 0), emptyList<Tag>()).single() as Intent.SetDutyContent
        assertEquals(emptyList<DutyStep>(), cleared.steps)
        assertEquals(0, cleared.leadDays)
    }

    @Test fun `it says what a series can't keep, and when a set shows up`() {
        assertNull(stepsProblem(listed, 3, "FREQ=WEEKLY"))
        assertNotNull(stepsProblem(listed, 0, "FREQ=HOURLY"))
        assertNotNull(stepsProblem(listOf(DutyStep(" ")), 0, null))
        assertNotNull(stepsProblem(listOf(DutyStep("Agenda", notes = "x".repeat(2001))), 0, null))
        assertEquals("Shows up 4 days before, in time for its first step. Due with its last step, 2 days after.", setSummary(listed, 0))
        assertNull(setSummary(listOf(DutyStep("Sweep")), 0))
    }

    @Test fun `steps can be added, dated, moved and removed`() {
        var now by mutableStateOf(listOf(DutyStep("Agenda", dayOffset = -1)))
        rule.setContent { AlongsideTheme(darkTheme = false, expressive = true) { StepsEditor(now, 0, null, { now = it }, {}) } }
        rule.onNodeWithText("1 day before").assertExists()
        rule.onNodeWithContentDescription("Put Agenda a day earlier").performClick()
        rule.onNodeWithText("+ Add a step").performClick()
        rule.waitForIdle()
        now = listOf(now[0], now[1].copy(title = "Notes"))
        rule.onNodeWithText("Give it a day").performClick()
        rule.onNodeWithContentDescription("Move Notes up").performClick()
        rule.waitForIdle()
        assertEquals(listOf(DutyStep("Notes", dayOffset = 0), DutyStep("Agenda", dayOffset = -2)), now)
        rule.onNodeWithContentDescription("Remove Notes").performClick()
        rule.waitForIdle()
        assertEquals(listOf(DutyStep("Agenda", dayOffset = -2)), now)
    }

    @Test fun `changed steps can be handed to the series`() {
        val used = mutableListOf<Pair<String, List<DutyStep>>>()
        rule.setContent { AlongsideTheme(darkTheme = false, expressive = true) { UseSteps(meeting, listed) { id, steps -> used += id to steps } } }
        rule.onNodeWithText("Use these steps from now on").performClick()
        assertEquals(listOf("d_meet01" to listed), used)
    }
}

package com.atonal440.alongside

import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.ai.ModelFields
import com.atonal440.alongside.domain.QuickAddDraft
import com.atonal440.alongside.domain.QuickAddParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime

class QuickAddDraftTest {
    private val today = LocalDate.of(2026, 10, 29)
    private fun parse(text: String) = QuickAddParser.parse(text, LocalDateTime.of(today, LocalTime.of(9, 0)))

    @Test
    fun `applyParsed fills title, date, time, repeat, and approx flag`() {
        val d = QuickAddDraft().applyParsed(parse("call dentist tomorrow at 2pm"))
        assertEquals("call dentist", d.title)
        assertEquals(today.plusDays(1), d.date)
        assertEquals(LocalTime.of(14, 0), d.time)
        assertNull(d.recurrence)
        assertFalse(d.approx)
    }

    @Test
    fun `applyParsed extracts recurrence and clearSchedule resets all schedule fields`() {
        val d = QuickAddDraft().applyParsed(parse("pay rent on the 1st of every month"))
        assertEquals("pay rent", d.title)
        assertTrue(d.recurrence?.contains("FREQ=MONTHLY") == true)
        val cleared = d.clearSchedule()
        assertNull(cleared.date)
        assertNull(cleared.time)
        assertNull(cleared.recurrence)
        assertFalse(cleared.approx)
    }

    @Test
    fun `applyModel updates untouched fields and preserves user edits`() {
        val initial = QuickAddDraft(title = "return drill", notes = "", plan = false)
        val edited = initial.copy(title = "Return Sam's blue drill")
        val merged = edited.applyModel(
            ModelFields("Return drill", "Check battery first", plan = true),
            titleAtStart = initial.title,
            notesAtStart = initial.notes,
            planAtStart = initial.plan,
        )
        assertEquals("Return Sam's blue drill", merged.title)
        assertEquals("Check battery first", merged.notes)
        assertTrue(merged.plan)
    }

    @Test
    fun `clearing date without recurrence clears time too`() {
        val d = QuickAddDraft(title = "Call", date = today, time = LocalTime.of(15, 0))
        val cleared = d.withDate(null)
        assertNull(cleared.date)
        assertNull(cleared.time)
    }

    @Test
    fun `toggleWaitingOn adds and removes blockers cleanly`() {
        val a = QuickAddDraft(title = "Ship").toggleWaitingOn("t_1").toggleWaitingOn("t_2")
        assertEquals(listOf("t_1", "t_2"), a.waitingOn)
        assertEquals(listOf("t_2"), a.toggleWaitingOn("t_1").waitingOn)
    }

    @Test
    fun `canSave enforces blank and length limits`() {
        assertFalse(QuickAddDraft().canSave)
        assertTrue(QuickAddDraft(title = "Buy milk").canSave)
        assertFalse(QuickAddDraft(title = "a".repeat(TaskLimits.TITLE_MAX + 1)).canSave)
        assertFalse(QuickAddDraft(title = "ok", notes = "a".repeat(TaskLimits.NOTES_MAX + 1)).canSave)
        assertFalse(QuickAddDraft(title = "ok", kickoff = "a".repeat(TaskLimits.KICKOFF_MAX + 1)).canSave)
    }
}

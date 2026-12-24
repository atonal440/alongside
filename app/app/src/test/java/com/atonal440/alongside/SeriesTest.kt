package com.atonal440.alongside

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.domain.dropIntents
import com.atonal440.alongside.domain.finishIntents
import com.atonal440.alongside.domain.justAfterNext
import com.atonal440.alongside.domain.liveSeries
import com.atonal440.alongside.domain.skipUntil
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class SeriesTest {
    private fun duty(id: String, status: DutyStatus = DutyStatus.ACTIVE, next: String? = "2026-11-01T12:00:00Z") =
        Duty(id = id, title = id, rrule = "FREQ=DAILY", dtstart = "2026-11-01T12:00:00Z", status = status, next_occurrence_at = next)

    @Test fun `the list hides ended series, puts soonest first and paused last`() {
        val list = liveSeries(
            listOf(
                duty("later", next = "2026-12-01T12:00:00Z"),
                duty("ended", status = DutyStatus.ENDED, next = null),
                duty("paused", status = DutyStatus.PAUSED, next = "2026-10-30T12:00:00Z"),
                duty("soon", next = "2026-11-02T12:00:00Z"),
            ),
        )
        assertEquals(listOf("soon", "later", "paused"), list.map { it.id })
    }

    @Test fun `only a zoneless series anchored at noon UTC is all-day`() {
        assertEquals(true, duty("a").isAllDay)
        assertEquals(false, duty("b", next = "2026-11-01T17:00:00Z").isAllDay)
        assertEquals(false, duty("c").copy(timezone = "UTC").isAllDay)
    }

    @Test fun `a skip starts just after the next one, or at the start of a day in the series' own terms`() {
        val allDay = duty("a", next = "2026-11-05T12:00:00Z")
        assertEquals("2026-11-05T12:01:00Z", justAfterNext(allDay))
        assertEquals("2026-11-09T00:00:00Z", skipUntil(allDay, LocalDate.of(2026, 11, 9), ZoneId.of("America/Chicago")))
        assertEquals(null, skipUntil(allDay, LocalDate.of(2026, 11, 5), ZoneId.of("America/Chicago")))
        val timed = duty("b", next = "2026-11-05T15:00:00Z").copy(timezone = "America/Chicago")
        assertEquals("2026-11-09T06:00:00Z", skipUntil(timed, LocalDate.of(2026, 11, 9), ZoneId.of("America/Chicago")))
        assertEquals(null, skipUntil(duty("c", next = null), LocalDate.of(2026, 11, 9)))
    }

    @Test fun `letting go of a task a series made takes the steps first, and finishing it keeps what was done`() {
        fun task(id: String, parent: String? = null, done: Boolean = false) =
            Task(id = id, title = id, parent_id = parent, status = if (done) TaskStatus.DONE else TaskStatus.PENDING)
        val root = task("root")
        val tasks = listOf(root, task("done", "root", done = true), task("open", "root"), task("under", "open"), task("mixed", "root"), task("part", "mixed", done = true))
        assertEquals(listOf("done", "under", "open", "part", "mixed", "root"), dropIntents(root, tasks).map { it.taskId })
        assertEquals(
            listOf(Intent.Delete("under"), Intent.Delete("open"), Intent.Complete("mixed"), Intent.Complete("root")),
            finishIntents(root, tasks),
        )
    }
}

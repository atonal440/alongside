package com.atonal440.alongside.data

import com.atonal440.alongside.domain.CalendarEvent
import com.atonal440.alongside.domain.CalendarSource
import com.atonal440.alongside.domain.CalendarState
import com.atonal440.alongside.domain.CalendarView
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.QuerySort
import com.atonal440.alongside.domain.QueryTags
import com.atonal440.alongside.domain.TASK_QUERY_VERSION
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.storedText
import com.atonal440.alongside.domain.toWire
import java.time.LocalTime
import java.time.ZoneOffset

/** A small, believable workspace for looking around without a server. Dates are relative to today. */
object SampleData {
    fun calendar(): CalendarView {
        val today = Clock.today()
        fun at(hour: Int, minute: Int = 0) = today.atTime(hour, minute).atZone(Clock.zone).toInstant().toWire()
        return CalendarView(
            CalendarState.Connected,
            listOf(CalendarSource("c_home", "Home", "#039be5"), CalendarSource("c_quartet", "Quartet", "#d50000")),
            listOf(
                CalendarEvent("e_visit", "Aunt June visiting", allDay = true, "$today", "${today.plusDays(2)}", "c_home"),
                CalendarEvent("e_lunch", "Lunch with Sam", allDay = false, at(12, 30), at(13, 30), "c_home", location = "The corner cafe", tentative = true),
                CalendarEvent("e_rehearsal", "Quartet rehearsal", allDay = false, at(18), at(20), "c_quartet", location = "Room 4"),
            ),
        )
    }

    fun workspace(): Workspace {
        val now = Clock.now()
        val today = Clock.today()
        val zone = Clock.zone
        fun day(offset: Long) = today.plusDays(offset).atTime(12, 0).atOffset(ZoneOffset.UTC).toInstant().toWire()
        fun at(offset: Long, hour: Int) = today.plusDays(offset).atTime(LocalTime.of(hour, 0)).atZone(zone).toInstant().toWire()
        fun deadline(offset: Long) = """{"kind":"date","date":"${today.plusDays(offset)}","timezone":"${zone.id}"}"""
        val created = now.minusSeconds(86_400 * 3).toWire()
        val stamp = now.toWire()

        fun task(
            id: String, title: String, project: String? = null, due: String? = null, allDay: Boolean? = null,
            deadline: String? = null, focused: Boolean = false, recurrence: String? = null, plan: Boolean = false,
            parent: String? = null, position: Double? = null, done: Boolean = false, deferKind: DeferKind = DeferKind.NONE,
            deferUntil: String? = null, kickoff: String? = null, notes: String? = null,
            priority: Priority = Priority.NONE, minutes: Int? = null, tags: List<String> = emptyList(),
        ) = Task(
            id = id, title = title, notes = notes, status = if (done) TaskStatus.DONE else TaskStatus.PENDING,
            due_date = due, due_all_day = allDay ?: due?.let { true }, recurrence = recurrence, deadline = deadline,
            task_type = if (plan) TaskType.PLAN else TaskType.ACTION, project_id = project, kickoff_note = kickoff,
            defer_kind = deferKind, defer_until = deferUntil,
            focused_until = if (focused) Clock.endOfToday().toWire() else null,
            parent_id = parent, position = position, created_at = created, updated_at = stamp,
            priority = priority, estimate_minutes = minutes, tag_ids = writeTagIds(tags),
        )

        val projects = listOf(
            Project("p_taxes", "Taxes", created_at = created, updated_at = created),
            Project("p_reeds", "Reeds", created_at = created, updated_at = created),
            Project("p_house", "Home", created_at = created, updated_at = created),
            Project("p_garden", "Garden", parent_id = "p_house", created_at = created, updated_at = created),
            Project("p_music", "Music room", parent_id = "p_house", created_at = created, updated_at = created),
            Project("p_alongside", "Alongside", created_at = created, updated_at = created),
        )

        val tasks = listOf(
            task(
                "t_tax", "Mail the Q3 estimated tax payment", "p_taxes", due = day(1), deadline = deadline(2),
                priority = Priority.URGENT, minutes = 30, tags = listOf("g_errand"),
                focused = true, recurrence = "FREQ=MONTHLY;INTERVAL=3",
                kickoff = "Vouchers are in the blue folder. Pay from savings, not checking, and copy the voucher number from last quarter's receipt.",
                notes = """
                    ## Filing checklist
                    - [x] Check prior **Form 1040-ES** voucher total
                    - [ ] Verify savings balance before `ACH` transfer

                    Use the [IRS Direct Pay portal](https://www.irs.gov/payments/direct-pay) or check https://www.irs.gov/businesses/small-businesses-self-employed/estimated-taxes for due dates.
                """.trimIndent(),
            ),
            task("t_tax_1", "Download the payment voucher", "p_taxes", parent = "t_tax", position = 1.0, done = true),
            task("t_tax_2", "Move money from savings", "p_taxes", parent = "t_tax", position = 2.0, done = true),
            task(
                "t_tax_3", "Pay online and save the receipt", "p_taxes", parent = "t_tax", position = 3.0,
                notes = "Pick \"Estimated tax\" and Q3. Screenshot the confirmation into Taxes/2026.",
            ),
            task("t_reeds", "Scrape and tie 12 reeds for Friday", "p_reeds", due = day(1), focused = true, priority = Priority.HIGH, minutes = 90),
            task("t_marta", "Reply to Marta about the quartet date", due = at(0, 17), allDay = false, minutes = 5, tags = listOf("g_message")),
            task("t_fig", "Water the fig, then the other fig", "p_garden", due = day(2), recurrence = "FREQ=DAILY;INTERVAL=3"),
            task("t_duties", "Draft the duties screen for Alongside", "p_alongside", plan = true),
            task("t_duties_1", "List what a duty owns", "p_alongside", parent = "t_duties", position = 1.0),
            task("t_duties_2", "Sketch the routine list", "p_alongside", parent = "t_duties", position = 2.0),
            task("t_duties_3", "Decide on catch-up wording", "p_alongside", parent = "t_duties", position = 3.0),
            task("t_duties_4", "Prototype the editor", "p_alongside", parent = "t_duties", position = 4.0),
            task("t_key", "Get a spare practice-room key cut", minutes = 20, tags = listOf("g_errand")),
            task("t_tuner", "Book the piano tuner", "p_music", deferKind = DeferKind.UNTIL, deferUntil = at(2, 9)),
            task("t_library", "Return the library scores", deferKind = DeferKind.UNTIL, deferUntil = at(2, 9)),
            task("t_schedule", "Send the quartet rehearsal schedule", tags = listOf("g_message")),
            task("t_poulenc", "Learn the Poulenc trio", "p_reeds", deferKind = DeferKind.SOMEDAY),
            task("t_repot", "Repot the snake plant", "p_garden", deferKind = DeferKind.SOMEDAY),
            task("t_shelves", "Put up the music shelves", "p_music", deferKind = DeferKind.SOMEDAY),
            task("t_cane", "Pick up reed cane", "p_reeds", done = true),
            task("t_bill", "Pay the electric bill", "p_house", done = true),
        )
        val links = listOf(
            TaskLink("t_marta", "t_schedule", LinkType.BLOCKS),
            TaskLink("t_duties", "t_tax", LinkType.RELATED),
        )
        val tags = listOf(
            Tag("g_errand", "errand", created_at = created, updated_at = created),
            Tag("g_message", "message", created_at = created, updated_at = created),
        )
        val filters = listOf(
            Triple("f_errands", "Out and about", TaskQuery(TASK_QUERY_VERSION, tags = QueryTags(any = listOf("g_errand")))),
            Triple("f_short", "Half an hour", TaskQuery(TASK_QUERY_VERSION, show = listOf(QueryShow.Ready), maxEstimateMinutes = 30, sort = QuerySort.Priority)),
        ).mapIndexed { i, (id, title, query) -> SavedFilter(id, title, i + 1.0, query.storedText(), created, created) }
        return Workspace(tasks, projects, links, syncedAtMillis = null, tags = tags, filters = filters)
    }
}

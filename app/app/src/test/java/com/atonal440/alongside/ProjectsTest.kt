package com.atonal440.alongside

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLink
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.QueuedOp
import com.atonal440.alongside.data.sync.heldBehind
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Filters
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.PositionWrite
import com.atonal440.alongside.domain.ProjectFacts
import com.atonal440.alongside.domain.archiveEffects
import com.atonal440.alongside.domain.deleteBlocker
import com.atonal440.alongside.domain.deleteEffects
import com.atonal440.alongside.domain.flatten
import com.atonal440.alongside.domain.moreText
import com.atonal440.alongside.domain.parentChoices
import com.atonal440.alongside.domain.pathTitle
import com.atonal440.alongside.domain.placeAt
import com.atonal440.alongside.domain.projectFacts
import com.atonal440.alongside.domain.projectSiblings
import com.atonal440.alongside.domain.projectTreeOf
import com.atonal440.alongside.domain.projectView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

/** The same cases as `pwa/test/domain/projects.test.ts` and `order.test.ts`, and the project page. */
class ProjectsTest {
    private val now = Instant.parse("2026-12-22T12:00:00Z")
    private val stamp = "2026-01-01T00:00:00Z"
    private fun project(id: String, parent: String? = null, position: Double? = null, status: ProjectStatus = ProjectStatus.ACTIVE, created: String = stamp) =
        Project(id, id, status = status, parent_id = parent, position = position, created_at = created, updated_at = stamp)
    private fun task(id: String, project: String? = null, parent: String? = null, done: Boolean = false, due: String? = null, allDay: Boolean = true, deadline: String? = null) =
        Task(
            id = id, title = id, project_id = project, parent_id = parent, status = if (done) TaskStatus.DONE else TaskStatus.PENDING,
            due_date = due, due_all_day = due?.let { allDay }, deadline = deadline, created_at = stamp, updated_at = stamp,
        )
    private fun duty(id: String, project: String?, status: DutyStatus = DutyStatus.ACTIVE) =
        Duty(id = id, title = id, project_id = project, rrule = "FREQ=DAILY", dtstart = "2026-12-01T12:00:00Z", status = status)
    private fun board(ws: Workspace) = Board(ws, now, ZoneOffset.UTC)
    private val chain = listOf(project("p_1"), project("p_2", "p_1"), project("p_3", "p_2"), project("p_4", "p_3"))

    @Test
    fun `the tree is in sibling order, and one whose parent is missing is at the top`() {
        val tree = projectTreeOf(
            listOf(
                project("p_b", created = "2026-02-01T00:00:00Z"), project("p_a"), project("p_first", position = 1.0),
                project("p_lost", "p_gone", 2.0), project("p_child", "p_a"),
            ),
        ).flatten()
        assertEquals(listOf("p_first" to 0, "p_lost" to 0, "p_a" to 0, "p_child" to 1, "p_b" to 0), tree.map { it.project.id to it.depth })
        assertEquals("p_1 / p_2 / p_3", Workspace(projects = chain).pathTitle("p_3"))
    }

    @Test
    fun `parent choices leave out its own tree, archived ones, and places too deep for all of it`() {
        val ws = Workspace(projects = chain + project("p_pair") + project("p_kid", "p_pair") + project("p_old", status = ProjectStatus.ARCHIVED) + project("p_in_old", "p_old"))
        fun choices(id: String?) = ws.parentChoices(id).map { it.project.id }
        assertEquals(listOf("p_1", "p_2", "p_3"), choices("p_pair"))
        assertEquals(listOf("p_pair"), choices("p_1"))
        assertEquals(listOf("p_1", "p_2", "p_3", "p_4", "p_pair", "p_kid"), choices(null))
        assertEquals(listOf("p_1", "p_pair"), ws.projectSiblings(ws.project("p_1")!!).map { it.id })
    }

    @Test
    fun `facts add up through every level, and steps count with their task`() {
        val ws = Workspace(
            tasks = listOf(
                task("late", "p_4", due = "2026-12-21T12:00:00Z"),
                task("timed", "p_2", due = "2026-12-22T11:00:00Z", allDay = false),
                task("friday", "p_1", due = "2026-12-25T12:00:00Z"),
                task("parent", "p_1"),
                task("step", "p_1", "parent", deadline = """{"kind":"date","date":"2026-12-23","timezone":"UTC"}"""),
                task("over", "p_1", done = true),
                task("left", "p_1", "over"),
            ),
            projects = chain,
        )
        val facts = board(ws).projectFacts(chain)
        assertEquals(ProjectFacts(5, 2, 2, LocalDate.parse("2026-12-22"), Instant.parse(stamp)), facts["p_1"])
        assertEquals(2, facts["p_2"]!!.open)
        assertEquals(1, facts["p_4"]!!.overdue)
        assertEquals("2 undated · Next: Today", facts["p_1"]!!.moreText(LocalDate.parse("2026-12-22")))
    }

    @Test
    fun `a project shows its own tasks, then each subproject's, without what is archived`() {
        val ws = Workspace(
            tasks = listOf(
                task("own", "p_1"), task("step", "p_1", "own"), task("deep", "p_3"), task("finished", "p_2", done = true),
                task("finished_step", "p_1", "own", done = true), task("hidden", "p_old"), task("elsewhere"),
            ),
            projects = chain + project("p_old", "p_1", status = ProjectStatus.ARCHIVED),
            duties = listOf(duty("d_on", "p_2"), duty("d_ended", "p_1", DutyStatus.ENDED)),
        )
        val view = board(ws).projectView("p_1")!!
        assertEquals(listOf(null to listOf("own"), "p_2 / p_3" to listOf("deep")), view.sections.map { s -> s.path to s.tasks.map { it.task.id } })
        assertEquals(listOf("p_2"), view.children.map { it.id })
        assertEquals(listOf("finished"), view.done.map { it.task.id })
        assertEquals(listOf("d_on"), view.series.map { it.id })
        assertNull(view.hiddenBy)
        assertEquals(listOf("p_1", "p_2"), board(ws).projectView("p_3")!!.above.map { it.id })
        assertNull(board(ws).projectView("p_gone"))
    }

    @Test
    fun `an archived project shows everything in it and names the one to reopen`() {
        val ws = Workspace(
            tasks = listOf(task("a", "p_in")),
            projects = listOf(project("p_old", status = ProjectStatus.ARCHIVED), project("p_in", "p_old")),
        )
        val view = board(ws).projectView("p_in")!!
        assertEquals("p_old", view.hiddenBy?.id)
        assertEquals(listOf("a"), view.sections.single().tasks.map { it.task.id })
        assertEquals(listOf("p_in"), board(ws).projectView("p_old")!!.children.map { it.id })
        // The nearest of two archived ones, as in the web app: reopening it then offers the next one up.
        val both = ws.copy(projects = ws.projects.map { it.copy(status = ProjectStatus.ARCHIVED) })
        assertEquals("p_in", board(both).projectView("p_in")!!.hiddenBy?.id)
    }

    @Test
    fun `a filter on a deleted project no longer narrows the list`() {
        val board = board(Workspace(tasks = listOf(task("a", "p_1"), task("b")), projects = chain))
        assertEquals(listOf("a"), board.filtered(Filters(projects = setOf("p_1"))).map { it.task.id })
        assertEquals(2, board.filtered(Filters(projects = setOf("p_gone"))).size)
        assertEquals(listOf("b"), board.filtered(Filters(projects = setOf(INBOX))).map { it.task.id })
    }

    @Test
    fun `says what archiving or deleting a project does`() {
        val ws = Workspace(
            tasks = listOf(task("in", "p_2"), task("done", "p_1", done = true), task("out"), task("free"), task("also", "p_1")),
            projects = chain,
            links = listOf(
                TaskLink("in", "out", LinkType.BLOCKS), TaskLink("also", "out", LinkType.BLOCKS),
                TaskLink("in", "also", LinkType.BLOCKS), TaskLink("done", "free", LinkType.BLOCKS),
            ),
            duties = listOf(duty("d_a", "p_3"), duty("d_b", "p_3", DutyStatus.PAUSED), duty("d_c", "p_1", DutyStatus.ENDED), duty("d_d", null)),
        )
        assertEquals(
            "It, 3 subprojects and 2 open tasks leave your lists. Reopening it brings everything back. 1 routine will make no tasks until then. " +
                "Any reminders on those tasks will still ring. 1 task elsewhere will still wait on them.",
            ws.archiveEffects("p_1"),
        )
        assertEquals("It has 3 subprojects. Move or delete those first.", ws.deleteBlocker("p_1"))
        assertNull(ws.deleteBlocker("p_4"))
        assertEquals("Its 1 task stays, with no project. This can't be undone.", ws.deleteEffects("p_2"))
        assertEquals("It is empty. This can't be undone.", ws.deleteEffects("p_4"))
        val archived = ws.copy(projects = ws.projects.map { if (it.id == "p_3") it.copy(status = ProjectStatus.ARCHIVED) else it })
        assertEquals("Its 2 routines stay, with no project. 1 active routine will be paused. This can't be undone.", archived.deleteEffects("p_3"))
    }

    @Test
    fun `placing writes only what it must`() {
        fun place(index: Int, vararg rows: Pair<String, Double?>) = placeAt(rows.toList(), "x", index)
        assertEquals(listOf(PositionWrite("x", 0.0)), place(0, "a" to 1.0, "b" to 2.0))
        assertEquals(listOf(PositionWrite("x", 1.5)), place(1, "a" to 1.0, "b" to 2.0))
        assertEquals(listOf(PositionWrite("x", 3.0)), place(9, "a" to 1.0, "b" to 2.0))
        assertEquals(listOf(PositionWrite("x", 1.0)), place(0))
        // Those never positioned sort last, so the ones ahead need a number too.
        assertEquals(listOf(PositionWrite("b", 6.0), PositionWrite("x", 7.0, "b")), place(2, "a" to 5.0, "b" to null, "c" to null))
        assertEquals(listOf(PositionWrite("x", 1.0)), place(0, "a" to null, "b" to null))
        // Too large to add to: start again from 1.
        assertEquals(listOf("b" to 2.0, "c" to 3.0, "x" to 4.0), place(3, "a" to 1.0, "b" to 1e18, "c" to null).map { it.id to it.position })
        assertEquals(listOf("a" to 1.0, "x" to 2.0, "b" to 3.0), place(1, "a" to 1e18, "b" to 1e18).map { it.id to it.position })
        // No number between two neighbours: those behind move up, last first.
        assertEquals(
            listOf(PositionWrite("c", 4.0), PositionWrite("b", 3.0, "c"), PositionWrite("x", 2.0, "b")),
            place(1, "a" to 1.0, "b" to 1.0, "c" to 3.0),
        )
        assertEquals(listOf(PositionWrite("b", 3.0), PositionWrite("x", 2.0, "b")), place(1, "a" to 1.0, "b" to 1.0, "c" to 9.0))
    }

    @Test
    fun `a refused position holds back the one that counted on it, without guessing its revision`() {
        val first = Intent.SetParent("b", "p", 6.0)
        val second = Intent.SetParent("x", "p", 7.0, after = "b")
        val other = Intent.SetParent("y", "p", 8.0)
        val later = listOf(second, other).mapIndexed { i, it -> QueuedOp(i + 2L, "c$i", it, 1, stamp) }
        assertEquals(listOf(second), heldBehind(first, later).map { it.intent })
        assertEquals(listOf("task:x"), second.writes)
        val project = Intent.SetProjectParent("p_x", null, 7.0, after = "p_b")
        assertEquals(1, heldBehind(Intent.SetProjectParent("p_b", null, 6.0), listOf(QueuedOp(2, "c", project, 1, stamp))).size)
    }
}

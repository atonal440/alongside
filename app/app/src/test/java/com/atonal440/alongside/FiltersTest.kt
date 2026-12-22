package com.atonal440.alongside

import com.atonal440.alongside.data.DeferKind
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.SavedFilter
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.ChosenFilter
import com.atonal440.alongside.domain.CurrentFilter
import com.atonal440.alongside.domain.FilterProblem
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.INBOX_QUERY
import com.atonal440.alongside.domain.QueryGroup
import com.atonal440.alongside.domain.QueryKind
import com.atonal440.alongside.domain.placesFor
import com.atonal440.alongside.domain.showing
import com.atonal440.alongside.domain.QueryProjects
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.QuerySort
import com.atonal440.alongside.domain.QueryTags
import com.atonal440.alongside.domain.QueryWhen
import com.atonal440.alongside.domain.READY
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.changedTo
import com.atonal440.alongside.domain.describe
import com.atonal440.alongside.domain.isWorthSaving
import com.atonal440.alongside.domain.listed
import com.atonal440.alongside.domain.namedByLine
import com.atonal440.alongside.domain.on
import com.atonal440.alongside.domain.onlyProject
import com.atonal440.alongside.domain.projectToggled
import com.atonal440.alongside.domain.refinementCount
import com.atonal440.alongside.domain.sameAs
import com.atonal440.alongside.domain.settled
import com.atonal440.alongside.domain.storedText
import com.atonal440.alongside.domain.taggedWith
import com.atonal440.alongside.domain.withTags
import com.atonal440.alongside.domain.withoutMissing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FiltersTest {
    private val all = TaskQuery(1)
    private val garden = taggedWith("g_garden").copy(projects = QueryProjects(listOf("p_house"), includeSubprojects = true))
    private fun saved(query: String, id: String = "f_garden", title: String = "Garden") = SavedFilter(id, title, 1.0, query)
    private val ws = Workspace(
        projects = listOf(Project("p_house", "House"), Project("p_attic", "Attic", parent_id = "p_house")),
        tags = listOf(Tag("g_garden", "garden"), Tag("g_phone", "phone")),
        filters = listOf(saved(garden.storedText())),
    )

    @Test fun `what is chosen can be taken back, and leaves no empty lists`() {
        val one = READY.projectToggled("p_house").withTags { copy(none = listOf("g_phone")) }
        assertEquals(QueryProjects(listOf("p_house"), includeSubprojects = true), one.projects)
        assertEquals(READY, one.projectToggled("p_house").withTags { copy(none = null) })
        // How the projects are meant is kept.
        val without = all.copy(projects = QueryProjects(listOf("p_house"), includeSubprojects = false, exclude = true))
        assertEquals(QueryProjects(listOf("p_house", null), includeSubprojects = false, exclude = true), without.projectToggled(null).projects)
        assertEquals(without.projects!!.copy(ids = listOf("p_attic")), without.projectToggled("p_house").projectToggled("p_attic", without.projects).projects)
    }

    @Test fun `order means nothing, and the usual sorting is no change`() {
        val query = all.copy(show = listOf(QueryShow.Done, QueryShow.Ready), projects = QueryProjects(listOf(null, "p_house"), true))
        assertTrue(query.sameAs(query.copy(show = query.show!!.reversed(), projects = QueryProjects(listOf("p_house", null), true, exclude = false), sort = QuerySort.Date)))
        assertFalse(query.sameAs(query.copy(sort = QuerySort.Title)))
        // What was finished is sorted by its last change anyway, so by date is a choice there.
        val done = all.copy(show = listOf(QueryShow.Done))
        assertFalse(done.sameAs(done.copy(sort = QuerySort.Date)))
        assertEquals(READY, done.copy(sort = QuerySort.Updated).showing(READY.show))
        assertEquals(QuerySort.Title, done.copy(sort = QuerySort.Title).showing(READY.show).sort)
        assertFalse(READY.copy(text = "  ").isWorthSaving)
        assertTrue(all.isWorthSaving)
    }

    @Test fun `the button counts what the chips and the search box do not show`() {
        assertEquals(0, READY.copy(text = "fig", sort = QuerySort.Date).refinementCount)
        assertEquals(4, garden.copy(priority = listOf(Priority.LOW)).refinementCount)
        assertEquals(2, all.copy(show = listOf(QueryShow.Done), sort = QuerySort.Title).refinementCount)
    }

    @Test fun `a new task goes in the one project on show`() {
        assertEquals("p_house", garden.onlyProject)
        assertEquals(INBOX, INBOX_QUERY.onlyProject)
        assertNull(garden.copy(projects = garden.projects!!.copy(exclude = true)).onlyProject)
        assertNull(READY.projectToggled("p_house").projectToggled(null).onlyProject)
    }

    @Test fun `says what a filter asks`() {
        val query = TaskQuery(
            1, listOf(QueryShow.Waiting, QueryShow.Ready), listOf(QueryWhen.Overdue), QueryProjects(listOf("p_attic", "p_gone", null), false, exclude = true),
            listOf(QueryKind.Plan), QueryTags(any = listOf("g_phone", "g_garden"), none = listOf("g_gone")), listOf(Priority.NONE, Priority.URGENT), 90, "fig", QuerySort.Title,
        )
        assertEquals(
            listOf(
                "Ready or Waiting", "Overdue", "not in House / Attic or a deleted project or no project itself", "Plans", "@garden or @phone",
                "without a deleted tag", "Urgent or no priority", "up to 1h 30m", "“fig”", "sorted by title",
            ),
            query.describe(ws),
        )
        assertEquals(emptyList<String>(), all.describe(ws))
    }

    @Test fun `an open filter is followed until it is changed, and again once the change is taken back`() {
        val open = ChosenFilter("f_garden")
        assertEquals(CurrentFilter(ws.filters.single(), garden), open.on(ws))
        val changed = open.changedTo(garden.copy(maxEstimateMinutes = 15), ws)
        assertTrue(changed.on(ws).changed)
        assertEquals(open, changed.changedTo(garden, ws))
        // Another device saves the same change.
        val synced = ws.copy(filters = listOf(saved(garden.copy(maxEstimateMinutes = 15).storedText())))
        assertFalse(changed.on(synced).changed)
        // Spaces around the words are no change, but stay in the box.
        assertEquals("  ", open.changedTo(garden.copy(text = "  "), ws).on(ws).also { assertFalse(it.changed) }.query!!.text)
    }

    @Test fun `a draft gives way once the filter has moved on from what it says`() {
        fun asking(query: TaskQuery) = ws.copy(filters = listOf(saved(query.storedText())))
        val open = ChosenFilter("f_garden")
        val quick = garden.copy(maxEstimateMinutes = 15)
        assertEquals(open, open.copy(draft = quick).settled(ws, asking(quick)))
        assertEquals(open, open.copy(draft = garden.copy(text = " ")).settled(ws, asking(quick)))
        val kept = open.copy(draft = garden.copy(text = "fig"))
        assertEquals(kept, kept.settled(ws, asking(quick)))
        // Not while nothing happened to it: a space being typed would vanish.
        val typing = open.copy(draft = garden.copy(text = " "))
        assertEquals(typing, typing.settled(ws, ws.copy(tags = emptyList())))
    }

    @Test fun `changes outlive the filter they were made to`() {
        val gone = ws.copy(filters = emptyList())
        val changed = ChosenFilter("f_garden", garden.copy(maxEstimateMinutes = 15)).on(gone)
        assertNull(changed.saved)
        assertEquals(15, changed.query!!.maxEstimateMinutes)
        assertTrue(ChosenFilter("f_garden").on(gone).isPlainReady)
        assertTrue(ChosenFilter(draft = READY.copy(group = QueryGroup.Project)).on(gone).isPlainReady)
    }

    @Test fun `a filter that cannot be read is open but asks nothing`() {
        val filters = listOf(saved("""{"version":2,"show":["snoozed"]}"""), saved("""{"version":1,"show":[]}""", "f_broken"))
        assertEquals(FilterProblem.Newer to null, ChosenFilter("f_garden").on(ws.copy(filters = filters)).let { it.problem to it.query })
        assertEquals(FilterProblem.Unreadable to null, ChosenFilter("f_broken").on(ws.copy(filters = filters)).let { it.problem to it.query })
    }

    @Test fun `a filter that cannot be read is not moved, not even to make room`() {
        val (a, c) = listOf("f_first", "f_third").map { saved(garden.storedText(), it).copy(position = null) }
        val newer = saved("""{"version":2}""", "f_newer").copy(position = null)
        assertNull(listOf(a, newer, c).placesFor("f_first", 1))
        assertNull(listOf(a, newer, c).placesFor("f_newer", -1))
        assertEquals(listOf("f_third"), listOf(a.copy(position = 1.0), newer.copy(position = 2.0), c).placesFor("f_third", -1)!!.map { it.id })
        assertNull(listOf(a, c).placesFor("f_first", -1))
    }

    @Test fun `what was deleted leaves a list of one's own, and is reported for a saved one`() {
        val gone = ws.copy(tags = emptyList(), projects = emptyList())
        assertEquals(all, ChosenFilter(draft = garden).on(gone).query)
        val current = ChosenFilter("f_garden").on(gone)
        assertEquals(garden, current.query)
        assertEquals(listOf("g_garden"), Board(gone).listed(current.query!!).missingTags)
        assertEquals(all, garden.withoutMissing(gone))
        assertEquals("The saved filter “Garden” names it and will need a change.", ws.namedByLine("g_garden"))
        assertEquals("The saved filters “Garden”, “Twin” name it and will need a change.", ws.copy(filters = ws.filters + saved(garden.storedText(), "f_twinn", "Twin")).namedByLine("p_house"))
        assertNull(ws.namedByLine("g_phone"))
    }

    @Test fun `a subtask is a row when the question is about what it has itself`() {
        val overdue = "2020-01-01T12:00:00.000Z"
        val tasks = Workspace(
            listOf(
                Task(id = "t_big", title = "Big"),
                Task(id = "t_step", title = "Step", parent_id = "t_big", due_date = overdue, due_all_day = true),
                Task(id = "t_old", title = "Old", status = TaskStatus.DONE, updated_at = "2026-01-01T00:00:00.000Z"),
                Task(id = "t_new", title = "New", status = TaskStatus.DONE, updated_at = "2026-01-02T00:00:00.000Z"),
            ),
        )
        fun ids(query: TaskQuery) = Board(tasks).listed(query).tasks.map { it.task.id }
        assertEquals(listOf("t_big"), ids(all))
        assertEquals(listOf("t_big"), ids(all.copy(whens = listOf(QueryWhen.None))))
        assertEquals(listOf("t_step"), ids(all.copy(whens = listOf(QueryWhen.Overdue))))
        assertEquals(listOf("t_big"), ids(all.copy(whens = listOf(QueryWhen.None, QueryWhen.Later))))
        assertEquals(listOf("t_step"), ids(all.copy(text = " step ")))
        assertEquals(listOf("t_new", "t_old"), ids(all.copy(show = listOf(QueryShow.Done))))
    }

    @Test fun `a subtask asked for by status is a row unless its task is one`() {
        val soon = "2999-01-01T00:00:00.000Z"
        val tasks = Workspace(
            listOf(
                Task(id = "t_big", title = "Big"),
                Task(id = "t_focus", title = "Focus", parent_id = "t_big", focused_until = soon),
                Task(id = "t_held", title = "Held", focused_until = soon),
                Task(id = "t_part", title = "Part", parent_id = "t_held", focused_until = soon),
                Task(id = "t_over", title = "Over", status = TaskStatus.DONE),
                Task(id = "t_left", title = "Left", parent_id = "t_over"),
                Task(id = "t_did", title = "Did", parent_id = "t_over", status = TaskStatus.DONE),
            ),
        )
        val board = Board(tasks)
        fun ids(query: TaskQuery) = board.listed(query).tasks.map { it.task.id }.toSet()
        assertEquals(setOf("t_focus", "t_held"), ids(all.copy(show = listOf(QueryShow.Focused))))
        assertEquals(2, board.showCounts[QueryShow.Focused])
        assertEquals(setOf("t_big", "t_held"), ids(READY))
        assertEquals(setOf("t_big", "t_held", "t_left"), ids(all))
        // One under a step that is only ready still shows.
        val deep = Board(tasks.copy(tasks = tasks.tasks.map { if (it.id == "t_big") it.copy(defer_kind = DeferKind.SOMEDAY) else it } + Task(id = "t_deep", title = "Deep", parent_id = "t_step1", focused_until = soon) + Task(id = "t_step1", title = "Step", parent_id = "t_big")))
        assertEquals(setOf("t_focus", "t_held", "t_deep"), deep.listed(all.copy(show = listOf(QueryShow.Ready, QueryShow.Focused))).tasks.map { it.task.id }.toSet())
        assertEquals(setOf("t_over"), ids(all.copy(show = listOf(QueryShow.Done))))
    }
}

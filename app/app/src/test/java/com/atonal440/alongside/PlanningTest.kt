package com.atonal440.alongside

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskStatus
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.writeTagIds
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Filters
import com.atonal440.alongside.domain.PlanningDraft
import com.atonal440.alongside.domain.QuickAddDraft
import com.atonal440.alongside.domain.QuickAddMarks
import com.atonal440.alongside.domain.SeriesDraft
import com.atonal440.alongside.domain.TaskEditDraft
import com.atonal440.alongside.domain.buildEditIntents
import com.atonal440.alongside.domain.buildSeriesIntents
import com.atonal440.alongside.domain.formatEstimate
import com.atonal440.alongside.domain.parseEstimate
import com.atonal440.alongside.domain.planningChanges
import com.atonal440.alongside.domain.tagTitleProblem
import com.atonal440.alongside.domain.taggedWith
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlanningTest {
    private val phone = Tag("g_phone", "Phone")
    private val errand = Tag("g_errand", "errand")
    private val home = Tag("g_home", "home")
    private val tags = listOf(phone, errand, home)
    private var made = 0
    private val mint = { "g_new${++made}" }

    private fun task(id: String, priority: Priority = Priority.NONE, minutes: Int? = null, tagIds: List<String> = emptyList(), parent: String? = null, done: Boolean = false, title: String = id) =
        Task(id, title, priority = priority, estimate_minutes = minutes, tag_ids = writeTagIds(tagIds), parent_id = parent, status = if (done) TaskStatus.DONE else TaskStatus.PENDING)

    @Test fun `estimates read back as they are written`() {
        assertEquals(listOf("5m", "45m", "1h", "1h 30m"), listOf(5, 45, 60, 90).map(::formatEstimate))
        listOf(5, 45, 60, 90, 60_000).forEach { assertEquals(it, parseEstimate(formatEstimate(it))) }
        assertEquals(20, parseEstimate(" 20 "))
        assertEquals(90, parseEstimate("1.5h"))
        listOf("", "0", "soon", "30m later", "60001").forEach { assertNull(it, parseEstimate(it)) }
    }

    @Test fun `an unreadable estimate or tag name stops a save, and an empty one does not`() {
        assertTrue(PlanningDraft().isValid)
        assertNotNull(PlanningDraft(estimate = "soon").estimateError)
        assertFalse(TaskEditDraft(title = "a", planning = PlanningDraft(estimate = "soon")).canSave(TaskEditDraft(title = "a")))
        assertNotNull(PlanningDraft(tagText = "@#x").tagError)
        assertNotNull(PlanningDraft(tagText = "x".repeat(51)).tagError)
        assertNull(PlanningDraft(tagText = " @ ").tagError)
        assertNotNull(PlanningDraft(tagIds = List(20) { "g_$it" }, tagText = "more").tagError)
    }

    @Test fun `a typed tag name finds the tag in any case, or becomes a new one once`() {
        assertEquals(listOf("g_phone"), PlanningDraft(tagText = "@PHONE").addTyped(tags).tagIds)
        val twice = PlanningDraft(tagText = "deep work").addTyped(tags).copy(tagText = "Deep Work").addTyped(tags)
        assertEquals(listOf("deep work"), twice.newTags)
        assertEquals("", twice.tagText)
        assertEquals("#no", PlanningDraft(tagText = "#no").addTyped(tags).tagText)
    }

    @Test fun `an untouched edit queues nothing`() {
        val row = task("t_1", Priority.HIGH, 90, listOf("g_phone", "g_gone"))
        val initial = TaskEditDraft.from(row, Workspace(listOf(row), tags = tags))
        assertFalse(initial.hasChanges(initial))
        assertEquals(emptyList<Intent>(), buildEditIntents(row, initial, initial, tags = tags))
        // The same time in other words is no change.
        assertFalse(initial.copy(planning = initial.planning.copy(estimate = "90")).hasChanges(initial))
    }

    @Test fun `an edit queues what changed, with new tags made first`() {
        val initial = PlanningDraft.from(task("t_1", Priority.HIGH, 90, listOf("g_phone", "g_errand")), Workspace(tags = tags))
        val draft = PlanningDraft(Priority.NONE, "", listOf("g_errand", "g_home"), newTags = listOf("waiting"), tagText = "PHONE")
        val intents = planningChanges(initial, draft.copy(tagIds = listOf("g_home")), tags, mint).taskIntents("t_1")
        assertEquals(
            listOf(
                Intent.SetPriority("t_1", Priority.NONE),
                Intent.SetEstimate("t_1", null),
                Intent.CreateTag("g_new1", "waiting"),
                Intent.SetTags("t_1", add = listOf("g_home", "g_new1"), remove = listOf("g_errand")),
            ),
            intents,
        )
    }

    @Test fun `a sync that brought or removed a tag meanwhile is respected`() {
        val picked = PlanningDraft(tagIds = listOf("g_deleted"), newTags = listOf("Home"))
        assertEquals(listOf<Intent>(Intent.SetTags("t_1", add = listOf("g_home"))), planningChanges(PlanningDraft(), picked, tags, mint).taskIntents("t_1"))
    }

    @Test fun `a series edit leaves out the fields that were not touched and keeps tags added elsewhere`() {
        val opened = Duty(id = "d_1", title = "Water", rrule = "FREQ=DAILY", dtstart = "2026-11-01T12:00:00Z", priority = Priority.LOW, estimate_minutes = 10, tag_ids = writeTagIds(listOf("g_home")))
        val initial = SeriesDraft.from(opened, Workspace(tags = tags))
        val renamed = buildSeriesIntents(opened, initial, initial.copy(title = " Water plants "), tags, mint).single() as Intent.SetDutyContent
        assertEquals("Water plants", renamed.title)
        assertNull(renamed.priority)
        assertFalse(renamed.setEstimate)
        assertNull(renamed.tagIds)

        val now = opened.copy(tag_ids = writeTagIds(listOf("g_home", "g_errand")))
        val edit = initial.copy(planning = initial.planning.copy(estimate = "", tagIds = emptyList(), newTags = listOf("garden")))
        val intents = buildSeriesIntents(now, initial, edit, tags, mint)
        assertEquals(Intent.CreateTag("g_new1", "garden"), intents[0])
        val content = intents[1] as Intent.SetDutyContent
        assertTrue(content.setEstimate)
        assertNull(content.estimateMinutes)
        assertEquals(listOf("g_errand", "g_new1"), content.tagIds)
    }

    @Test fun `a series edit keeps what another device changed while the sheet was open`() {
        val opened = Duty(id = "d_1", title = "Water", rrule = "FREQ=DAILY", dtstart = "2026-11-01T12:00:00Z")
        val initial = SeriesDraft.from(opened, Workspace())
        val now = opened.copy(title = "Water plants", notes = "Not the fern")
        val content = buildSeriesIntents(now, initial, initial.copy(planning = PlanningDraft(Priority.HIGH)), tags, mint).single() as Intent.SetDutyContent
        assertEquals("Water plants", content.title)
        assertEquals("Not the fern", content.notes)
        assertEquals(Priority.HIGH, content.priority)
    }

    @Test fun `a picked tag that the sync swapped for the server's is still put on, or taken off`() {
        val local = Tag("g_local", "Errand")
        val picked = PlanningDraft().toggleTag(local)
        assertEquals(listOf<Intent>(Intent.SetTags("t_1", add = listOf("g_errand"))), planningChanges(PlanningDraft(), picked, tags, mint).taskIntents("t_1"))
        assertEquals(listOf<Intent>(Intent.SetTags("t_1", add = emptyList(), remove = listOf("g_errand"))), planningChanges(picked, PlanningDraft(), tags, mint).taskIntents("t_1"))
        assertEquals(emptyList<Intent>(), planningChanges(picked, picked, tags, mint).taskIntents("t_1"))
    }

    @Test fun `an open step of finished work still counts for its tag`() {
        val board = Board(Workspace(listOf(task("t_done", done = true), task("t_open", tagIds = listOf("g_phone"), parent = "t_done")), tags = tags))
        assertEquals(listOf("t_open"), board.filtered(taggedWith("g_phone")).map { it.task.id })
    }

    @Test fun `quick-add marks fill in the draft and add to what is there`() {
        val names = tags.map { QuickAddMarks.Name(it.id, it.title) }
        val marks = QuickAddMarks.read("Call Sam @phone @new-one !high ~15m", listOf(), names)
        val draft = QuickAddDraft(projectId = "p_1", planning = PlanningDraft(tagIds = listOf("g_home"))).applyMarks(marks, tags)
        assertEquals("p_1", draft.projectId)
        assertEquals(PlanningDraft(Priority.HIGH, "15m", listOf("g_home", "g_phone"), listOf("new-one")), draft.planning.copy(titles = emptyMap()))
        assertEquals("Call Sam", marks.rest)

        val full = PlanningDraft(tagIds = List(20) { "g_$it" }).withMarks(marks, tags)
        assertEquals("Phone", full.tagText)
        assertFalse(full.isValid)
    }

    @Test fun `filters narrow by tag, priority and estimate, looking at subtasks too`() {
        val board = Board(
            Workspace(
                listOf(
                    task("t_big", Priority.HIGH, 240),
                    task("t_step", Priority.LOW, 10, listOf("g_phone"), parent = "t_big"),
                    task("t_unknown", Priority.HIGH, tagIds = listOf("g_phone", "g_home")),
                    task("t_done", minutes = 5, tagIds = listOf("g_phone"), done = true),
                ),
                tags = tags,
            ),
        )
        fun ids(filters: Filters) = board.filtered(filters).map { it.task.id }.toSet()
        assertEquals(setOf("t_big", "t_unknown"), ids(Filters()))
        assertEquals(setOf("t_step"), ids(Filters(maxEstimateMinutes = 15)))
        assertEquals(setOf("t_step", "t_unknown"), ids(taggedWith("g_phone")))
        assertEquals(setOf("t_unknown"), ids(Filters(tags = setOf("g_phone"), priorities = setOf(Priority.HIGH, Priority.URGENT))))
        assertEquals(setOf("t_unknown"), ids(Filters(query = "@hom")))
        assertEquals(setOf("t_step", "t_unknown"), ids(Filters(query = "@phone")))
        assertEquals(3, Filters(tags = setOf("a"), priorities = setOf(Priority.LOW), maxEstimateMinutes = 15).refinementCount)
        assertTrue(Filters(tags = setOf("g_gone")).knownIn(board.ws).isPlainReady)
    }

    @Test fun `tag names follow the server's rules and are not shared`() {
        assertNull(tagTitleProblem("deep work", tags))
        assertNotNull(tagTitleProblem("PHONE", tags))
        assertNull(tagTitleProblem("PHONE", tags, except = "g_phone"))
        listOf("", "@x", "#x", "a\nb", "x".repeat(51)).forEach { assertNotNull(it, tagTitleProblem(it)) }
    }
}

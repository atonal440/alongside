package com.atonal440.alongside

import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLink
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.MemorySyncStore
import com.atonal440.alongside.data.sync.RetainedReason
import com.atonal440.alongside.data.sync.SyncEngine
import com.atonal440.alongside.domain.EditSection
import com.atonal440.alongside.domain.LinkKind
import com.atonal440.alongside.domain.linkCandidateConflicts
import com.atonal440.alongside.domain.TaskEditDraft
import com.atonal440.alongside.domain.buildEditIntents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

class TaskEditTest {
    private val pacific = ZoneId.of("America/Los_Angeles")
    private val now = Instant.parse("2026-10-24T18:00:00Z")

    @Test
    fun `draft loads own dates in their zone, ignores inherited dates, and maps all link directions`() {
        val parent = Task(
            id = "t_parent",
            title = "Parent",
            available_from = """{"kind":"date","date":"2026-11-01","timezone":"America/Los_Angeles"}""",
            deadline = """{"kind":"date","date":"2026-11-20","timezone":"America/Los_Angeles"}""",
        )
        val child = Task(
            id = "t_child",
            title = "Child",
            notes = "Body",
            kickoff_note = "Start here",
            session_log = "Carry forward",
            task_type = com.atonal440.alongside.data.TaskType.PLAN,
            project_id = "p_1",
            due_date = "2026-11-05T17:00:00Z", // 9:00 AM PST
            due_all_day = false,
            deadline = """{"kind":"instant","at":"2026-11-10T18:30:00Z","timezone":"America/New_York"}""", // 1:30 PM EST
            available_from = null, // inherits parent's, must stay null in edit draft
            parent_id = "t_parent",
        )
        val blocker = Task(id = "t_block", title = "Blocker")
        val unlocked = Task(id = "t_unlock", title = "Unlocked")
        val peer = Task(id = "t_peer", title = "Peer")
        val ws = Workspace(
            tasks = listOf(parent, child, blocker, unlocked, peer),
            projects = listOf(Project("p_1", "Work")),
            links = listOf(
                TaskLink("t_block", "t_child", com.atonal440.alongside.data.LinkType.BLOCKS),
                TaskLink("t_child", "t_unlock", com.atonal440.alongside.data.LinkType.BLOCKS),
                TaskLink("t_child", "t_peer", com.atonal440.alongside.data.LinkType.RELATED),
            ),
        )

        val draft = TaskEditDraft.from(child, ws, pacific)
        assertEquals("Child", draft.title)
        assertEquals("Body", draft.notes)
        assertEquals("Start here", draft.kickoffNote)
        assertEquals("Carry forward", draft.sessionLog)
        assertTrue(draft.plan)
        assertEquals("p_1", draft.projectId)
        assertEquals(LocalDate.of(2026, 11, 5), draft.dueDate)
        assertEquals(LocalTime.of(9, 0), draft.dueTime)
        assertEquals(LocalDate.of(2026, 11, 10), draft.deadlineDate)
        // Stored as 1:30 PM New York; the editor shows it in the phone's zone so a day-only edit keeps the real moment.
        assertEquals(LocalTime.of(10, 30), draft.deadlineTime)
        assertNull(draft.availableFromDate)
        assertNull(draft.availableFromTime)
        assertEquals(listOf("t_block"), draft.waitingOn)
        assertEquals(listOf("t_unlock"), draft.blocking)
        assertEquals(listOf("t_peer"), draft.related)
    }

    @Test
    fun `buildEditIntents emits nothing on no-op and minimal commands for edits`() {
        val task = Task(id = "t_1", title = "Original", notes = null, due_date = "2026-11-01T12:00:00Z", due_all_day = true)
        val ws = Workspace(tasks = listOf(task, Task("t_z", "Z"), Task("t_a", "A")))
        val initial = TaskEditDraft.from(task, ws, pacific)

        // Whitespace-only difference in empty notes is not a change.
        assertTrue(buildEditIntents(task, initial, initial.copy(notes = "   "), pacific, now).isEmpty())

        // Single-field notes edit leaves title, kickoff, and sessionLog untouched.
        val notesEdit = buildEditIntents(task, initial, initial.copy(notes = "  New note  "), pacific, now)
        assertEquals(1, notesEdit.size)
        val content = notesEdit.single() as Intent.SetContent
        assertNull(content.title)
        assertTrue(content.setNotes)
        assertEquals("New note", content.notes)
        assertFalse(content.setKickoffNote)
        assertFalse(content.setSessionLog)

        // Clearing due date emits SetDue(null, null).
        val clearDue = buildEditIntents(task, initial, initial.copy(dueDate = null, dueTime = null), pacific, now)
        assertEquals(listOf(Intent.SetDue("t_1", null, null)), clearDue)

        // Related links canonicalize ascending endpoint order.
        val addRelated = buildEditIntents(task, initial, initial.copy(related = listOf("t_a")), pacific, now).single() as Intent.AddLink
        assertEquals("t_1", addRelated.canonicalFrom)
        assertEquals("t_a", addRelated.canonicalTo)
        val taskZ = Task(id = "t_z", title = "Z")
        val initZ = TaskEditDraft.from(taskZ, ws, pacific)
        val addRelatedRev = buildEditIntents(taskZ, initZ, initZ.copy(related = listOf("t_a")), pacific, now).single() as Intent.AddLink
        assertEquals("t_a", addRelatedRev.canonicalFrom)
        assertEquals("t_z", addRelatedRev.canonicalTo)

        // Removing one names it the way it is stored, which for an old link may be descending.
        val related = com.atonal440.alongside.data.LinkType.RELATED
        val initLinked = initZ.copy(related = listOf("t_a"))
        fun unlink(vararg links: TaskLink) = buildEditIntents(taskZ, initLinked, initZ, pacific, now, links.toList()).single()
        assertEquals(Intent.RemoveLink("t_z", "t_z", "t_a", related), unlink(TaskLink("t_z", "t_a", related)))
        assertEquals(Intent.RemoveLink("t_z", "t_a", "t_z", related), unlink(TaskLink("t_a", "t_z", related)))
    }

    @Test
    fun `dateWindowError catches opening date on or after deadline`() {
        val draft = TaskEditDraft(
            title = "Task",
            availableFromDate = LocalDate.of(2026, 11, 10),
            deadlineDate = LocalDate.of(2026, 11, 9),
        )
        assertNotNull(draft.dateWindowError(pacific, now))
        assertFalse(draft.canSave(TaskEditDraft(title = "Task"), pacific, now))
    }

    @Test
    fun `editTask syncs content, type, project, dates, and links end-to-end and surfaces conflicts`() = runBlocking {
        val server = FakeServer().apply {
            put("t_main", "Old title")
            put("t_other", "Other")
            put("t_peer", "Peer")
        }
        val engine = SyncEngine(MemorySyncStore(), { server }, { now }, Dispatchers.Unconfined)
        engine.load("https://w.example")
        engine.sync()

        val task = engine.workspace.value.task("t_main")!!
        val initial = TaskEditDraft.from(task, engine.workspace.value, pacific)
        val edited = initial.copy(
            title = "Updated title",
            notes = "Check [docs](https://example.com)",
            kickoffNote = "Open folder",
            sessionLog = "Carry note",
            plan = true,
            dueDate = LocalDate.of(2026, 11, 5),
            dueTime = LocalTime.of(14, 0),
            deadlineDate = LocalDate.of(2026, 11, 10),
            availableFromDate = LocalDate.of(2026, 11, 2),
            waitingOn = listOf("t_other"),
            related = listOf("t_peer"),
        )
        val intents = buildEditIntents(task, initial, edited, pacific, now)
        engine.commit(intents)

        // Optimistic view updates immediately before sync.
        val optimistic = engine.workspace.value.task("t_main")!!
        assertEquals("Updated title", optimistic.title)
        assertEquals(com.atonal440.alongside.data.TaskType.PLAN, optimistic.task_type)
        assertEquals(listOf("t_other"), engine.workspace.value.blockersOf("t_main").map { it.id })
        assertEquals(listOf("t_peer"), engine.workspace.value.relatedTo("t_main").map { it.id })

        engine.sync()
        assertTrue(engine.retained.value.isEmpty())
        val synced = engine.workspace.value.task("t_main")!!
        assertEquals("Updated title", synced.title)
        assertEquals("Check [docs](https://example.com)", synced.notes)
        assertEquals("Open folder", synced.kickoff_note)
        assertEquals("Carry note", synced.session_log)
        assertEquals(com.atonal440.alongside.data.TaskType.PLAN, synced.task_type)
        assertNotNull(synced.deadline)
        assertNotNull(synced.available_from)
        assertNotNull(server.linkRow("t_other", "t_main", "blocks"))
        assertNotNull(server.linkRow("t_main", "t_peer", "related"))

        // Clear due date + remove link + conflict test
        val clearDraft = TaskEditDraft.from(synced, engine.workspace.value, pacific)
        val clearIntents = buildEditIntents(
            synced,
            clearDraft,
            clearDraft.copy(dueDate = null, dueTime = null, waitingOn = emptyList()),
            pacific,
            now,
        )
        engine.commit(clearIntents)
        assertNull(engine.workspace.value.task("t_main")!!.due_date)
        assertTrue(engine.workspace.value.blockersOf("t_main").isEmpty())

        engine.sync()
        assertTrue(engine.retained.value.isEmpty())
        assertNull(engine.workspace.value.task("t_main")!!.due_date)
        assertNull(server.linkRow("t_other", "t_main", "blocks"))

        // Conflict when server edits title concurrently
        val beforeConflict = engine.workspace.value.task("t_main")!!
        val cInitial = TaskEditDraft.from(beforeConflict, engine.workspace.value, pacific)
        engine.commit(buildEditIntents(beforeConflict, cInitial, cInitial.copy(title = "Phone title"), pacific, now))
        server.edit("t_main") { kotlinx.serialization.json.JsonObject(it + ("title" to JsonPrimitive("Web title"))) }
        engine.sync()
        assertEquals(1, engine.retained.value.size)
        assertTrue(engine.retained.value.single().reason is RetainedReason.Conflict)
        assertEquals("Web title", engine.workspace.value.task("t_main")!!.title)
    }

    @Test
    fun `editing only the day of a deadline set in another zone keeps its time of day on the phone`() {
        val task = Task(
            id = "t_1",
            title = "T",
            deadline = """{"kind":"instant","at":"2026-11-10T18:30:00Z","timezone":"America/New_York"}""",
        )
        val ws = Workspace(tasks = listOf(task))
        val initial = TaskEditDraft.from(task, ws, pacific)
        val next = initial.copy(deadlineDate = LocalDate.of(2026, 11, 11))
        val dates = buildEditIntents(task, initial, next, pacific, now).single() as Intent.SetDates
        assertTrue(dates.deadline!!.contains("2026-11-11T18:30:00Z"))
    }

    @Test
    fun `all-day due date loads as its UTC day on a phone far ahead of UTC`() {
        val task = Task(id = "t_1", title = "T", due_date = "2026-11-05T12:00:00Z", due_all_day = true)
        val draft = TaskEditDraft.from(task, Workspace(tasks = listOf(task)), ZoneId.of("Pacific/Auckland"))
        assertEquals(LocalDate.of(2026, 11, 5), draft.dueDate)
    }

    @Test
    fun `link candidates that contradict the draft or loop are refused`() {
        val a = Task("t_a", "A"); val b = Task("t_b", "B"); val c = Task("t_c", "C"); val d = Task("t_d", "D")
        // a blocks b, b blocks c
        val ws = Workspace(
            tasks = listOf(a, b, c, d),
            links = listOf(
                TaskLink("t_a", "t_b", com.atonal440.alongside.data.LinkType.BLOCKS),
                TaskLink("t_b", "t_c", com.atonal440.alongside.data.LinkType.BLOCKS),
            ),
        )
        val draft = TaskEditDraft.from(a, ws, pacific)
        // a already blocks c transitively, so c can't block a; d is fine either way.
        assertTrue(linkCandidateConflicts(ws, "t_a", draft, LinkKind.WaitingOn, "t_c"))
        assertFalse(linkCandidateConflicts(ws, "t_a", draft, LinkKind.WaitingOn, "t_d"))
        // d has no path back to a, so a may block d.
        assertFalse(linkCandidateConflicts(ws, "t_a", draft, LinkKind.Blocks, "t_d"))
        // Can't both wait on and block the same task in one draft.
        assertTrue(linkCandidateConflicts(ws, "t_a", draft.copy(waitingOn = listOf("t_d")), LinkKind.Blocks, "t_d"))
        assertTrue(linkCandidateConflicts(ws, "t_a", draft.copy(blocking = listOf("t_d")), LinkKind.WaitingOn, "t_d"))
        // From c's side, a (which reaches c) can't be something c blocks.
        assertTrue(linkCandidateConflicts(ws, "t_c", TaskEditDraft.from(c, ws, pacific), LinkKind.Blocks, "t_a"))
        assertFalse(linkCandidateConflicts(ws, "t_a", draft, LinkKind.Related, "t_c"))
        // Draft edits count: once a's blocking link is removed in the draft, a no longer reaches c.
        val unlinked = draft.copy(blocking = emptyList())
        assertFalse(linkCandidateConflicts(ws, "t_a", unlinked, LinkKind.WaitingOn, "t_c"))
        // And a link added in the draft counts: d blocking b now reaches c, so d can't wait on c.
        val dDraft = TaskEditDraft.from(d, ws, pacific).copy(blocking = listOf("t_b"))
        assertTrue(linkCandidateConflicts(ws, "t_d", dDraft, LinkKind.WaitingOn, "t_c"))
    }

    @Test
    fun `edit sections enum covers all editor targets`() {
        assertEquals(7, EditSection.entries.size)
    }
}

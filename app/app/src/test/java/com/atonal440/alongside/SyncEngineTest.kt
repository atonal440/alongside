package com.atonal440.alongside

import com.atonal440.alongside.data.ApiException
import com.atonal440.alongside.data.TaskType
import com.atonal440.alongside.data.sync.CANONICAL_FORMAT
import com.atonal440.alongside.data.sync.CanonicalWorkspace
import com.atonal440.alongside.data.sync.EditPart
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.MemorySyncStore
import com.atonal440.alongside.data.sync.QueuedOp
import com.atonal440.alongside.data.sync.RetainedReason
import com.atonal440.alongside.data.sync.SyncContractException
import com.atonal440.alongside.data.sync.SyncApi
import com.atonal440.alongside.data.sync.SyncCursor
import com.atonal440.alongside.data.sync.SyncEngine
import com.atonal440.alongside.data.sync.SyncImage
import com.atonal440.alongside.data.sync.SyncStatus
import com.atonal440.alongside.data.sync.SyncWire
import com.atonal440.alongside.data.sync.applyStagedPull
import com.atonal440.alongside.data.sync.mintId
import com.atonal440.alongside.data.sync.predictBase
import com.atonal440.alongside.data.sync.withStoredLinkEnds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.time.Instant

class SyncEngineTest {
    private val server = FakeServer()
    private val store = MemorySyncStore()
    private fun engine(s: MemorySyncStore = store) = SyncEngine(s, { server }, { Instant.parse("2026-10-24T12:00:30Z") }, Dispatchers.Unconfined)
    private fun loaded(e: SyncEngine = engine()) = runBlocking { e.load("https://w.example"); e }
    private fun SyncEngine.task(id: String) = workspace.value.task(id)

    @Test
    fun `first sync bootstraps from a snapshot and later syncs read deltas`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        assertEquals(listOf("t_aaaaa"), e.workspace.value.tasks.map { it.id })
        assertEquals(1, server.snapshotRequests)
        server.put("t_bbbbb")
        e.sync()
        assertEquals(setOf("t_aaaaa", "t_bbbbb"), e.workspace.value.tasks.map { it.id }.toSet())
        assertEquals(1, server.snapshotRequests)
        assertEquals(SyncStatus.Idle, e.status.value)
        assertTrue(store.canonical != null)
    }

    @Test
    fun `entities the app does not keep move the cursor without rewriting the stored copy`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        val stored = store.canonical
        server.noise()
        e.sync()
        assertTrue(stored === store.canonical)
        e.sync()
        assertEquals(1, e.workspace.value.tasks.size)
    }

    @Test
    fun `an offline write is shown at once, survives a failed sync and is sent once when back online`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        server.offline = true
        e.commit(listOf(Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z")))
        assertEquals("2026-10-25T00:00:00Z", e.task("t_aaaaa")!!.focused_until)
        e.sync()
        assertTrue(e.status.value is SyncStatus.Failed)
        assertEquals("2026-10-25T00:00:00Z", e.task("t_aaaaa")!!.focused_until)
        assertTrue(e.hasPendingWrites)
        server.offline = false
        e.sync()
        assertFalse(e.hasPendingWrites)
        assertEquals("2026-10-25T00:00:00Z", e.task("t_aaaaa")!!.focused_until)
        assertEquals(1, server.applied.size)
        assertEquals("2026-10-25T00:00:00Z", server.row("t_aaaaa")!!["focused_until"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a lost response resends the saved envelope and the server applies it once`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Reopen("t_aaaaa")))
        server.loseNextResponse = true
        e.sync()
        assertTrue(e.hasPendingWrites)
        val savedId = store.state!!.queue.single().sent!!["commandId"]
        assertEquals(JsonPrimitive(store.state!!.queue.single().commandId), savedId)
        server.put("t_other")
        e.sync()
        assertFalse(e.hasPendingWrites)
        assertEquals(1, server.applied.size)
        assertEquals(2L, server.revision("t_aaaaa"))
    }

    @Test
    fun `a server error stops the flush and keeps everything queued in order`() = runBlocking {
        server.put("t_aaaaa"); server.put("t_bbbbb")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z"), Intent.Focus("t_bbbbb", "2026-10-25T00:00:00Z")))
        server.failNext = ApiException(503, "busy")
        e.sync()
        val queue = store.state!!.queue
        assertEquals(listOf("t_aaaaa", "t_bbbbb"), queue.map { it.intent.taskId })
        assertEquals(1, queue[0].attempts)
        assertTrue(store.state!!.retained.isEmpty())
        e.sync()
        assertFalse(e.hasPendingWrites)
        assertEquals(2, server.applied.size)
    }

    @Test
    fun `a command committed behind a gateway error is not counted twice by the next write`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z")))
        server.failAfterApply = ApiException(502, "Bad gateway")
        val deltasBefore = server.deltaRequests
        e.sync()
        // The server committed it, but the phone doesn't know, so it must not pull the result in yet.
        assertEquals(2L, server.revision("t_aaaaa"))
        assertEquals(deltasBefore, server.deltaRequests)
        e.commit(listOf(Intent.Defer("t_aaaaa", com.atonal440.alongside.data.DeferKind.SOMEDAY)))
        assertEquals(listOf(1L, 2L), store.state!!.queue.map { it.base })
        e.sync()
        assertTrue(e.retained.value.isEmpty())
        assertFalse(e.hasPendingWrites)
        assertEquals(com.atonal440.alongside.data.DeferKind.SOMEDAY, e.task("t_aaaaa")!!.defer_kind)
        assertEquals(3L, server.revision("t_aaaaa"))
    }

    @Test
    fun `a write made against a stale revision is retained as a conflict and retrying rebases it`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z")))
        // Another device wrote the task before this phone's command got there.
        server.edit("t_aaaaa") { JsonObject(it + ("title" to JsonPrimitive("Renamed"))) }
        e.sync()
        val retained = e.retained.value.single()
        val reason = retained.reason as RetainedReason.Conflict
        assertEquals(2L, reason.currentRevision)
        assertEquals("Renamed", e.task("t_aaaaa")!!.title)
        assertNull(e.task("t_aaaaa")!!.focused_until)
        e.retryRetained(listOf(retained.id))
        assertTrue(e.retained.value.isEmpty())
        assertEquals(2L, store.state!!.queue.single().base)
        e.sync()
        assertEquals("2026-10-25T00:00:00Z", e.task("t_aaaaa")!!.focused_until)
        assertEquals("Renamed", e.task("t_aaaaa")!!.title)
    }

    @Test
    fun `one part of a refused edit is sent again and the rest is left as the server has it`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.SetContent("t_aaaaa", title = "Mine", setNotes = true, notes = "My notes")))
        val made = store.state!!.queue.single().createdAt
        server.edit("t_aaaaa") { JsonObject(it + ("title" to JsonPrimitive("Theirs")) + ("notes" to JsonPrimitive("Their notes"))) }
        e.sync()
        e.retryRetained(e.retained.value.single().id, setOf(EditPart.NOTES))
        assertEquals(made, store.state!!.queue.single().createdAt)
        e.sync()
        assertTrue(e.retained.value.isEmpty())
        assertEquals("Theirs" to "My notes", server.row("t_aaaaa")!!.let { it["title"]!!.jsonPrimitive.content to it["notes"]!!.jsonPrimitive.content })
    }

    @Test
    fun `trying all again passes over what is already so when its turn comes`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        suspend fun refuse(vararg intents: Intent, meanwhile: (JsonObject) -> JsonObject) {
            e.commit(intents.toList())
            server.edit("t_aaaaa", meanwhile)
            e.sync()
            assertEquals(intents.size, e.retained.value.size)
            e.retryRetained(e.retained.value.map { it.id })
        }
        fun queued() = store.state!!.queue.map { it.intent }
        // Finished on the other device too: finishing it twice is refused, and would hold the notes back again.
        val notes = Intent.SetContent("t_aaaaa", setNotes = true, notes = "Mine")
        refuse(Intent.SetType("t_aaaaa", TaskType.PLAN), Intent.Complete("t_aaaaa"), notes) { JsonObject(it + ("status" to JsonPrimitive("done"))) }
        assertEquals(listOf(Intent.SetType("t_aaaaa", TaskType.PLAN), notes), queued())
        e.sync()
        // The last title is what the other device chose as well, but the one before it would replace that.
        val (first, last) = Intent.SetContent("t_aaaaa", title = "A") to Intent.SetContent("t_aaaaa", title = "B")
        refuse(first, last) { JsonObject(it + ("title" to JsonPrimitive("B"))) }
        assertEquals(listOf<Intent>(first, last), queued())
        assertTrue(e.retained.value.isEmpty())
    }

    @Test
    fun `trying all again keeps an undo while what it undoes may still be refused`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Complete("t_aaaaa"), Intent.Reopen("t_aaaaa")))
        server.edit("t_aaaaa") { JsonObject(it + ("title" to JsonPrimitive("Theirs"))) }
        server.put("t_step1")
        server.edit("t_step1") { JsonObject(it + ("parent_id" to JsonPrimitive("t_aaaaa"))) }
        e.sync()
        // With an open step the completion does not show here, so the task looks reopened already.
        e.retryRetained(e.retained.value.map { it.id })
        assertEquals(listOf<Intent>(Intent.Complete("t_aaaaa"), Intent.Reopen("t_aaaaa")), store.state!!.queue.map { it.intent })
    }

    @Test
    fun `non-structural edits skip entity pre-fetch when canonical cache matches base`() = runBlocking {
        server.put("t_aaaaa", "Before")
        val e = loaded()
        e.sync()
        server.entityRequests = 0
        e.commit(listOf(Intent.SetContent("t_aaaaa", title = "After")))
        e.sync()
        assertEquals(0, server.entityRequests)
        assertEquals("After", server.row("t_aaaaa")!!["title"]!!.jsonPrimitive.content)
        assertEquals("After", e.task("t_aaaaa")!!.title)
    }

    @Test
    fun `batched task creation lands task, due date, opening date, and waiting-on link in one changes call`() = runBlocking {
        server.put("t_block")
        val e = loaded()
        e.sync()
        e.commit(
            listOf(
                Intent.Create(
                    taskId = "t_batch",
                    title = "File taxes",
                    notes = "Use savings",
                    taskType = com.atonal440.alongside.data.TaskType.PLAN,
                    kickoffNote = "Open blue folder",
                    dueDate = "2026-11-10T12:00:00Z",
                    dueAllDay = true,
                    availableFrom = """{"kind":"date","date":"2026-11-02","timezone":"UTC"}""",
                    waitingOn = listOf("t_block"),
                ),
            ),
        )
        e.sync()
        assertEquals(1, server.applied.size)
        assertEquals("File taxes", e.task("t_batch")!!.title)
        assertEquals("2026-11-10T12:00:00Z", e.task("t_batch")!!.due_date)
        assertEquals(1L, server.linkRevision("t_block", "t_batch", "blocks"))
    }

    @Test
    fun `commands queued behind a conflicted one on the same task are held, not sent against a coincidental revision`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z"), Intent.Delete("t_aaaaa")))
        assertEquals(listOf(1L, 2L), store.state!!.queue.map { it.base })
        // Another device edits the task, so the focus conflicts and the delete's guess (2) now matches the server.
        server.edit("t_aaaaa") { JsonObject(it + ("title" to JsonPrimitive("Edited elsewhere"))) }
        e.sync()
        assertEquals(listOf("Conflict", "Dependency"), e.retained.value.map { it.reason::class.simpleName })
        assertEquals("Edited elsewhere", server.row("t_aaaaa")!!["title"]!!.jsonPrimitive.content)
        assertEquals("Edited elsewhere", e.task("t_aaaaa")!!.title)
        // Retrying both rebases them in order.
        e.retryRetained(e.retained.value.map { it.id })
        assertEquals(listOf(2L, 3L), store.state!!.queue.map { it.base })
    }

    @Test
    fun `a refused create retains the commands queued on its task`() = runBlocking {
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Create("t_newnew", "Fig", null, com.atonal440.alongside.data.TaskType.ACTION), Intent.SetProject("t_newnew", "p_x"), Intent.Create("t_fine1", "Ok", null, com.atonal440.alongside.data.TaskType.ACTION)))
        // The create is refused for good; the project move behind it can never apply.
        server.failNext = ApiException(422, "Title is not allowed.", "validation_failed")
        e.sync()
        val retained = e.retained.value
        assertEquals(2, retained.size)
        assertTrue(retained[0].reason is RetainedReason.Rejected)
        assertEquals(RetainedReason.Dependency("t_newnew", "Not sent because what it depends on was rejected."), retained[1].reason)
        assertNull(e.task("t_newnew"))
        assertEquals("Ok", e.task("t_fine1")!!.title)
    }

    @Test
    fun `a structural conflict rebuilds the envelope once`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Complete("t_aaaaa", null)))
        server.bumpStructuralAfterRead = true
        e.sync()
        assertEquals(com.atonal440.alongside.data.TaskStatus.DONE, e.task("t_aaaaa")!!.status)
        assertTrue(e.retained.value.isEmpty())
        assertEquals(server.structural, server.applied.single()["commands"]!!.jsonArray.single().jsonObject["expectedStructuralRevision"]!!.jsonPrimitive.content.toLong())
    }

    @Test
    fun `writes queued behind a landed command are guarded by the revision it left`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Complete("t_aaaaa", null), Intent.Reopen("t_aaaaa")))
        assertEquals(listOf(1L, 2L), store.state!!.queue.map { it.base })
        e.sync()
        assertTrue(e.retained.value.isEmpty())
        assertEquals(com.atonal440.alongside.data.TaskStatus.PENDING, e.task("t_aaaaa")!!.status)
        assertEquals(3L, server.revision("t_aaaaa"))
    }

    @Test
    fun `a sync reset from the server falls back to one snapshot`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        server.epoch = 2; server.seq = 40
        server.put("t_bbbbb")
        server.resetNext = true
        e.sync()
        assertEquals(2, server.snapshotRequests)
        assertEquals(setOf("t_aaaaa", "t_bbbbb"), e.workspace.value.tasks.map { it.id }.toSet())
    }

    @Test
    fun `the stored queue and canonical copy come back after a restart`() = runBlocking {
        server.put("t_aaaaa")
        val first = loaded()
        first.sync()
        server.offline = true
        first.commit(listOf(Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z")))
        val second = loaded(engine())
        assertEquals("2026-10-25T00:00:00Z", second.task("t_aaaaa")!!.focused_until)
        // A different server starts clean.
        val other = engine()
        runBlocking { other.load("https://other.example") }
        assertTrue(other.workspace.value.tasks.isEmpty())
    }

    @Test
    fun `a stored copy from a build that kept fewer kinds is shown, then replaced by a snapshot`() = runBlocking {
        server.put("t_aaaaa")
        loaded().sync()
        store.canonical = store.canonical!!.copy(format = 1)
        val e = loaded(engine())
        assertEquals(1, e.workspace.value.tasks.size)
        e.sync()
        assertEquals(2, server.snapshotRequests)
        e.sync()
        assertEquals(2, server.snapshotRequests)
        assertEquals(CANONICAL_FORMAT, store.canonical!!.format)
    }

    @Test
    fun `switching source discards the queue`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.Reopen("t_aaaaa")))
        e.reset("https://other.example")
        assertFalse(e.hasPendingWrites)
        assertTrue(e.workspace.value.tasks.isEmpty())
    }

    @Test
    fun `a queue made for one server is never sent to the server switched to`() = runBlocking {
        val old = FakeServer().also { it.put("t_aaaaa") }
        val next = FakeServer()
        var current: SyncApi = old
        val e = SyncEngine(MemorySyncStore(), { current }, { Instant.parse("2026-10-24T12:00:30Z") }, Dispatchers.Unconfined)
        e.load("https://old.example")
        e.sync()
        old.offline = true
        e.commit(listOf(Intent.Create("t_newnew", "Fig", null, com.atonal440.alongside.data.TaskType.ACTION)))
        e.reset("https://next.example") { current = next }
        e.sync()
        assertTrue(next.applied.isEmpty())
        assertTrue(old.applied.isEmpty())
        assertTrue(e.workspace.value.tasks.isEmpty())
    }

    @Test
    fun `after a crash between the canonical write and the state write absorbed commands are not counted twice`() = runBlocking {
        server.put("t_aaaaa")
        val e = loaded()
        e.sync()
        val before = store.state!!
        e.commit(listOf(Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z")))
        e.sync()
        // The pull saved the canonical file but the process died before the state that cleared `landed`.
        assertTrue(store.state!!.queue.isEmpty())
        val op = QueuedOp(99, "c_lost1", Intent.Focus("t_aaaaa", "2026-10-25T00:00:00Z"), 1, "2026-10-24T12:00:00Z")
        store.state = before.copy(landed = listOf(op), landedAt = before.landedAt ?: SyncCursor(0, 1))
        val restarted = loaded(engine())
        restarted.commit(listOf(Intent.Reopen("t_aaaaa")))
        assertEquals(server.revision("t_aaaaa"), store.state!!.queue.single().base)
        restarted.sync()
        assertTrue(restarted.retained.value.isEmpty())
    }

    @Test
    fun `landed commands are kept on restart unless the stored copy moved past them`() = runBlocking {
        val op = QueuedOp(7, "c_landed", Intent.Reopen("t_aaaaa"), 1, "2026-10-24T12:00:00Z")
        val keep = MemorySyncStore().also {
            it.state = com.atonal440.alongside.data.sync.SyncState("https://w.example", nextId = 8, landed = listOf(op), landedAt = SyncCursor(0, 5))
            it.canonical = com.atonal440.alongside.data.sync.CanonicalFile("https://w.example", SyncCursor(0, 3), emptyList())
        }
        loaded(engine(keep)).commit(listOf(Intent.Reopen("t_aaaaa")))
        assertEquals(1, keep.state!!.landed.size)
        val drop = MemorySyncStore().also {
            it.state = com.atonal440.alongside.data.sync.SyncState("https://w.example", nextId = 8, landed = listOf(op), landedAt = SyncCursor(0, 5))
            it.canonical = com.atonal440.alongside.data.sync.CanonicalFile("https://w.example", SyncCursor(0, 6), emptyList())
        }
        loaded(engine(drop)).commit(listOf(Intent.Reopen("t_aaaaa")))
        assertTrue(drop.state!!.landed.isEmpty())
    }

    @Test
    fun `predicted bases count the commands ahead`() {
        val image = SyncImage("task", "t_aaaaa", 4, row = server.taskRow("t_aaaaa"))
        val canonical = CanonicalWorkspace(SyncCursor(1, 2), mapOf(image.id to image))
        fun op(i: Intent) = QueuedOp(1, "c_x", i, null, "2026-10-24T12:00:00Z")
        assertEquals(4L, predictBase(canonical, emptyList(), "task:t_aaaaa"))
        assertEquals(6L, predictBase(canonical, listOf(op(Intent.Reopen("t_aaaaa")), op(Intent.Complete("t_aaaaa", null))), "task:t_aaaaa"))
        assertEquals(1L, predictBase(canonical, listOf(op(Intent.Complete("t_aaaaa", "t_next1"))), "task:t_next1"))
        assertNull(predictBase(null, emptyList(), "task:t_new"))
    }

    @Test
    fun `a staged pull must continue exactly and may not regress a revision`() {
        val image = SyncImage("task", "t_aaaaa", 2, row = server.taskRow("t_aaaaa"))
        val base = CanonicalWorkspace(SyncCursor(1, 5), mapOf(image.id to image))
        fun page(from: Long, to: Long, revision: Long) = SyncWire.delta(kotlinx.serialization.json.buildJsonObject {
            val cur = { s: Long -> kotlinx.serialization.json.buildJsonObject { put("epoch", JsonPrimitive(1)); put("sequence", JsonPrimitive(s)) } }
            put("contractVersion", JsonPrimitive(2)); put("from", cur(from)); put("cursor", cur(to)); put("watermark", cur(to)); put("hasMore", JsonPrimitive(false))
            put("changes", kotlinx.serialization.json.JsonArray(listOf(kotlinx.serialization.json.buildJsonObject {
                put("sequence", JsonPrimitive(to))
                put("entity", kotlinx.serialization.json.buildJsonObject {
                    put("entity", JsonPrimitive("task")); put("key", JsonPrimitive("t_aaaaa")); put("revision", JsonPrimitive(revision))
                    put("deletedAt", JsonNull); put("row", server.taskRow("t_aaaaa"))
                })
            })))
        })
        assertEquals(SyncCursor(1, 6), applyStagedPull(base, listOf(page(5, 6, 3))).cursor)
        for (bad in listOf(page(4, 6, 3), page(5, 6, 2))) {
            try { applyStagedPull(base, listOf(bad)); fail("should have been rejected") } catch (_: SyncContractException) {}
        }
    }

    private fun createDuty(id: String = "d_series1", title: String = "Water the plants") =
        Intent.CreateDuty(id, title, null, com.atonal440.alongside.data.TaskType.ACTION, null, com.atonal440.alongside.data.DutyCatchUp.NEXT, "FREQ=WEEKLY;BYDAY=MO", "2026-11-02T12:00:00Z", null)

    @Test
    fun `a new series shows in the workspace at once and is created once online`() = runBlocking {
        val e = loaded()
        e.commit(listOf(createDuty()))
        assertEquals("Water the plants", e.workspace.value.duty("d_series1")?.title)
        assertTrue("no task exists until the worker makes one", e.workspace.value.tasks.isEmpty())
        e.sync()
        val cmd = server.applied.single()["commands"]!!.jsonArray.single().jsonObject
        assertEquals("duty.create", cmd["kind"]!!.jsonPrimitive.content)
        assertEquals(server.structural.toString(), cmd["expectedStructuralRevision"]!!.jsonPrimitive.content)
        assertEquals("FREQ=WEEKLY;BYDAY=MO", cmd["values"]!!.jsonObject["schedule"]!!.jsonObject["rrule"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, cmd["values"]!!.jsonObject["schedule"]!!.jsonObject["timezone"])
        assertEquals(1L, server.dutyRevision("d_series1"))
        assertEquals("Water the plants", e.workspace.value.duty("d_series1")?.title)
        assertFalse(e.hasPendingWrites)
    }

    @Test
    fun `a series edited in the same session it was created is created first and then changed at revision 1`() = runBlocking {
        val e = loaded()
        e.commit(listOf(createDuty(), Intent.SetDutyContent("d_series1", "Water the ferns", null, com.atonal440.alongside.data.TaskType.ACTION, com.atonal440.alongside.data.DutyCatchUp.NEXT), Intent.SetDutyStatus("d_series1", com.atonal440.alongside.data.DutyStatus.PAUSED)))
        e.sync()
        val kinds = server.applied.map { it["commands"]!!.jsonArray.single().jsonObject["kind"]!!.jsonPrimitive.content }
        assertEquals(listOf("duty.create", "duty.content.set", "duty.status.set"), kinds)
        assertEquals(3L, server.dutyRevision("d_series1"))
        assertEquals(com.atonal440.alongside.data.DutyStatus.PAUSED, e.workspace.value.duty("d_series1")?.status)
        assertTrue(e.retained.value.isEmpty())
    }

    @Test
    fun `editing and pausing a series are guarded by the revision it was made against`() = runBlocking {
        server.putDuty("d_series1", "Water the plants")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.SetDutyContent("d_series1", "Water the ferns", "Mist them too", com.atonal440.alongside.data.TaskType.PLAN, com.atonal440.alongside.data.DutyCatchUp.ALL), Intent.SetDutyStatus("d_series1", com.atonal440.alongside.data.DutyStatus.PAUSED)))
        assertEquals("Water the ferns", e.workspace.value.duty("d_series1")?.title)
        assertEquals(com.atonal440.alongside.data.DutyStatus.PAUSED, e.workspace.value.duty("d_series1")?.status)
        e.sync()
        val kinds = server.applied.map { it["commands"]!!.jsonArray.single().jsonObject["kind"]!!.jsonPrimitive.content }
        assertEquals(listOf("duty.content.set", "duty.status.set"), kinds)
        val row = server.dutyRowOf("d_series1")!!
        assertEquals("Water the ferns", row["title"]!!.jsonPrimitive.content)
        assertEquals("plan", row["task_type"]!!.jsonPrimitive.content)
        assertEquals("all", row["catch_up"]!!.jsonPrimitive.content)
        assertEquals("paused", row["status"]!!.jsonPrimitive.content)
        assertEquals(3L, server.dutyRevision("d_series1"))
    }

    @Test
    fun `an ended series cannot be changed, and the refusal is kept`() = runBlocking {
        server.putDuty("d_series1", status = "ended")
        val e = loaded()
        e.sync()
        e.commit(listOf(Intent.SetDutyStatus("d_series1", com.atonal440.alongside.data.DutyStatus.ACTIVE)))
        assertEquals(com.atonal440.alongside.data.DutyStatus.ENDED, e.workspace.value.duty("d_series1")?.status)
        e.sync()
        val kept = e.retained.value.single()
        assertTrue(kept.reason is RetainedReason.Rejected)
        assertEquals(com.atonal440.alongside.data.DutyStatus.ENDED, e.workspace.value.duty("d_series1")?.status)
    }

    @Test
    fun `a refused series keeps the edits queued behind it`() = runBlocking {
        server.putDuty("d_series1")
        val e = loaded()
        e.sync()
        e.commit(listOf(createDuty("d_series1"), Intent.SetDutyStatus("d_series1", com.atonal440.alongside.data.DutyStatus.PAUSED)))
        e.sync()
        assertEquals(2, e.retained.value.size)
        assertTrue(e.retained.value.last().reason is RetainedReason.Dependency)
        assertEquals("active", server.dutyRowOf("d_series1")!!["status"]!!.jsonPrimitive.content)
    }

    @Test
    fun `envelopes carry the guards the worker expects`() {
        val row = com.atonal440.alongside.data.AlongsideApi.json.decodeFromJsonElement(com.atonal440.alongside.data.Task.serializer(), server.taskRow("t_aaaaa", recurrence = "FREQ=DAILY"))
        val ctx = com.atonal440.alongside.data.sync.BuildContext(row, structuralRevision = 7, projectRevision = 3)
        fun env(intent: Intent, base: Long?) = com.atonal440.alongside.data.sync.buildEnvelope(QueuedOp(1, "c_abcde", intent, base, "t"), ctx)
        val complete = env(Intent.Complete("t_aaaaa", null), 2)["commands"]!!.jsonArray.single().jsonObject
        assertEquals("task.complete", complete["kind"]!!.jsonPrimitive.content)
        assertEquals("2", complete["expectedRevision"]!!.jsonPrimitive.content)
        assertEquals("7", complete["expectedStructuralRevision"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, complete["successor"])
        val move = env(Intent.SetProject("t_aaaaa", "p_1"), 2)["commands"]!!.jsonArray.single().jsonObject
        assertEquals("3", move["project"]!!.jsonObject["expectedRevision"]!!.jsonPrimitive.content)
        try { env(Intent.Reopen("t_aaaaa"), null); fail("a command with no base is refused") } catch (_: com.atonal440.alongside.data.sync.EnvelopeRefused) {}

        val series = Intent.CreateDuty("d_aaaaa", "Rent", "Pay it", com.atonal440.alongside.data.TaskType.ACTION, "p_1", com.atonal440.alongside.data.DutyCatchUp.NEXT, "FREQ=MONTHLY;BYMONTHDAY=1", "2026-11-01T17:00:00Z", "America/Los_Angeles")
        val create = env(series, null)["commands"]!!.jsonArray.single().jsonObject
        assertEquals("duty.create", create["kind"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, create["expectedRevision"])
        assertEquals("7", create["expectedStructuralRevision"]!!.jsonPrimitive.content)
        val values = create["values"]!!.jsonObject
        assertEquals("3", values["project"]!!.jsonObject["expectedRevision"]!!.jsonPrimitive.content)
        assertEquals("America/Los_Angeles", values["schedule"]!!.jsonObject["timezone"]!!.jsonPrimitive.content)
        assertEquals("2026-11-01T17:00:00Z", values["schedule"]!!.jsonObject["dtstart"]!!.jsonPrimitive.content)

        val dutyRow = com.atonal440.alongside.data.AlongsideApi.json.decodeFromJsonElement(com.atonal440.alongside.data.Duty.serializer(), server.dutyRow("d_aaaaa"))
        val dutyCtx = com.atonal440.alongside.data.sync.BuildContext(null, structuralRevision = 7, projectRevision = null, duty = dutyRow)
        val edit = com.atonal440.alongside.data.sync.buildEnvelope(QueuedOp(1, "c_abcde", Intent.SetDutyContent("d_aaaaa", "Rent", null, com.atonal440.alongside.data.TaskType.ACTION, com.atonal440.alongside.data.DutyCatchUp.ALL), 4, "t"), dutyCtx)["commands"]!!.jsonArray.single().jsonObject
        assertEquals("duty.content.set", edit["kind"]!!.jsonPrimitive.content)
        assertEquals("4", edit["expectedRevision"]!!.jsonPrimitive.content)
        assertEquals("all", edit["values"]!!.jsonObject["catchUp"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, edit["values"]!!.jsonObject["project"])
        assertFalse("duty commands are standalone", "expectedStructuralRevision" in edit)
        try { com.atonal440.alongside.data.sync.buildEnvelope(QueuedOp(1, "c_abcde", Intent.SetDutyStatus("d_aaaaa", com.atonal440.alongside.data.DutyStatus.PAUSED), 4, "t"), ctx); fail("a missing duty row is refused") } catch (_: com.atonal440.alongside.data.sync.EnvelopeRefused) {}
    }

    @Test
    fun `zero-change delta pull preserves workspace content and cached CanonicalView while advancing syncedAtMillis`() = runBlocking {
        server.put("t_aaaaa")
        var clock = Instant.parse("2026-10-24T12:00:00Z")
        val e = SyncEngine(store, { server }, { clock }, Dispatchers.Unconfined)
        e.load("https://w.example")
        e.sync()
        val beforeWs = e.workspace.value
        assertEquals(clock.toEpochMilli(), e.syncedAtMillis.value)

        // Advance server log with ignored entity so delta has 0 kept changes.
        server.noise()
        clock = Instant.parse("2026-10-24T12:05:00Z")
        e.sync()
        val afterWs = e.workspace.value
        assertTrue(beforeWs.sameContentAs(afterWs))
        assertEquals(clock.toEpochMilli(), e.syncedAtMillis.value)

        // Also check applyStagedPull reuses the cached CanonicalView instance on 0 kept changes.
        val image = SyncImage("task", "t_aaaaa", 1, row = server.taskRow("t_aaaaa"))
        val base = CanonicalWorkspace(SyncCursor(1, 1), mapOf(image.id to image)).also { it.view }
        val emptyPage = SyncWire.delta(kotlinx.serialization.json.buildJsonObject {
            val cur = { s: Long -> kotlinx.serialization.json.buildJsonObject { put("epoch", JsonPrimitive(1)); put("sequence", JsonPrimitive(s)) } }
            put("contractVersion", JsonPrimitive(2)); put("from", cur(1)); put("cursor", cur(2)); put("watermark", cur(2)); put("hasMore", JsonPrimitive(false))
            put("changes", kotlinx.serialization.json.JsonArray(emptyList()))
        })
        val pulled = applyStagedPull(base, listOf(emptyPage))
        assertTrue(pulled.view === base.view)
    }

    @Test
    fun `incremental delta pull updates CanonicalView for added, modified, and deleted entities`() {
        fun projectRow(id: String, title: String) = kotlinx.serialization.json.buildJsonObject {
            put("id", id); put("title", title); put("notes", JsonNull); put("kickoff_note", JsonNull)
            put("status", "active"); put("created_at", "2026-10-01T00:00:00Z"); put("updated_at", "2026-10-01T00:00:00Z")
        }
        fun linkRow(from: String, to: String) = kotlinx.serialization.json.buildJsonObject {
            put("from_task_id", from); put("to_task_id", to); put("link_type", "blocks")
        }
        val p1 = SyncImage("project", "p_1", 1, row = projectRow("p_1", "Work"))
        val t1 = SyncImage("task", "t_1", 1, row = server.taskRow("t_1", "First"))
        val t2 = SyncImage("task", "t_2", 1, row = server.taskRow("t_2", "Second"))
        val d1 = SyncImage("duty", "d_1", 1, row = server.dutyRow("d_1", "Daily"))
        val l1Key = com.atonal440.alongside.data.sync.linkKey("t_1", "t_2", "blocks")
        val l1 = SyncImage("link", l1Key, 1, row = linkRow("t_1", "t_2"))
        val base = CanonicalWorkspace(SyncCursor(1, 5), listOf(p1, t1, t2, d1, l1).associateBy { it.id }).also { it.view }

        fun change(seq: Long, entity: String, key: String, rev: Long, row: JsonObject?) = kotlinx.serialization.json.buildJsonObject {
            put("sequence", JsonPrimitive(seq))
            put("entity", kotlinx.serialization.json.buildJsonObject {
                put("entity", JsonPrimitive(entity)); put("key", JsonPrimitive(key)); put("revision", JsonPrimitive(rev))
                put("deletedAt", if (row == null) JsonPrimitive("2026-10-24T00:00:00Z") else JsonNull)
                put("row", row ?: JsonNull)
            })
        }
        val page1 = SyncWire.delta(kotlinx.serialization.json.buildJsonObject {
            val cur = { s: Long -> kotlinx.serialization.json.buildJsonObject { put("epoch", JsonPrimitive(1)); put("sequence", JsonPrimitive(s)) } }
            put("contractVersion", JsonPrimitive(2)); put("from", cur(5)); put("cursor", cur(8)); put("watermark", cur(11)); put("hasMore", JsonPrimitive(true))
            put("changes", kotlinx.serialization.json.JsonArray(listOf(
                change(6, "task", "t_1", 2, server.taskRow("t_1", "First edited")),
                change(7, "task", "t_3", 1, server.taskRow("t_3", "Third")),
                change(8, "link", l1Key, 2, null),
            )))
        })
        val page2 = SyncWire.delta(kotlinx.serialization.json.buildJsonObject {
            val cur = { s: Long -> kotlinx.serialization.json.buildJsonObject { put("epoch", JsonPrimitive(1)); put("sequence", JsonPrimitive(s)) } }
            put("contractVersion", JsonPrimitive(2)); put("from", cur(8)); put("cursor", cur(11)); put("watermark", cur(11)); put("hasMore", JsonPrimitive(false))
            put("changes", kotlinx.serialization.json.JsonArray(listOf(
                change(9, "task", "t_1", 3, server.taskRow("t_1", "First final")),
                change(10, "duty", "d_1", 2, null),
                change(11, "project", "p_1", 2, projectRow("p_1", "Work updated")),
            )))
        })

        val updated = applyStagedPull(base, listOf(page1, page2))
        val freshFromImages = CanonicalWorkspace(updated.cursor, updated.images).view
        assertEquals(freshFromImages.tasks.toSet(), updated.view.tasks.toSet())
        assertEquals(freshFromImages.projects.toSet(), updated.view.projects.toSet())
        assertEquals(freshFromImages.links.toSet(), updated.view.links.toSet())
        assertEquals(freshFromImages.duties.toSet(), updated.view.duties.toSet())
        assertEquals("First final", updated.view.tasks.first { it.id == "t_1" }.title)
        assertTrue(updated.view.tasks.any { it.id == "t_3" })
        assertTrue(updated.view.links.isEmpty())
        assertTrue(updated.view.duties.isEmpty())
        assertEquals("Work updated", updated.view.projects.single().title)
    }

    @Test
    fun `a related removal queued by an older build finds its link, and an old descending link keeps its own ends`() {
        val related = com.atonal440.alongside.data.LinkType.RELATED
        fun state(from: String, to: String) = com.atonal440.alongside.data.sync.SyncState(queue = listOf(QueuedOp(1, "c_unlink", Intent.RemoveLink("t_z", from, to, related), 1, "2026-10-24T12:00:00Z")))
        fun canonical(from: String, to: String) = SyncImage("link", com.atonal440.alongside.data.sync.linkKey(from, to, related), 1, row = JsonObject(emptyMap()))
            .let { CanonicalWorkspace(SyncCursor(1, 1), mapOf(it.id to it)) }
        fun ends(s: com.atonal440.alongside.data.sync.SyncState) = (s.queue.single().intent as Intent.RemoveLink).let { it.fromId to it.toId }
        assertEquals("t_a" to "t_z", ends(state("t_z", "t_a").withStoredLinkEnds(canonical("t_a", "t_z"))))
        assertEquals("t_z" to "t_a", ends(state("t_z", "t_a").withStoredLinkEnds(canonical("t_z", "t_a"))))
    }
}

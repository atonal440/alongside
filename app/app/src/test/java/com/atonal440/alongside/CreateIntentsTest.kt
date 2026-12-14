package com.atonal440.alongside

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.sync.BuildContext
import com.atonal440.alongside.data.sync.CanonicalView
import com.atonal440.alongside.data.sync.EnvelopeRefused
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.QueuedOp
import com.atonal440.alongside.data.sync.buildEnvelope
import com.atonal440.alongside.data.sync.overlay
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** Task creation batching: kickoff note, project, due date, opening day, and waiting-on links. */
class CreateIntentsTest {
    private val server = FakeServer()
    private fun row(deadline: String? = null): Task =
        AlongsideApi.json.decodeFromJsonElement(
            Task.serializer(),
            JsonObject(server.taskRow("t_aaaaa") + ("deadline" to (deadline?.let(::JsonPrimitive) ?: JsonNull))),
        )

    private fun envelope(intent: Intent, base: Long?, row: Task? = row(), projectRev: Long? = 3L): JsonObject =
        buildEnvelope(QueuedOp(1, "c_abcde", intent, base, "t"), BuildContext(row, structuralRevision = 7, projectRevision = projectRev))

    @Test fun `a simple create carries its kickoff note and project in one command without envelope structural guard`() {
        val env = envelope(Intent.Create("t_aaaaa", "Taxes", null, "plan", kickoffNote = "Start with the W-2s", projectId = "p_1"), null, null)
        assertNull(env["expectedStructuralRevision"])
        val cmd = env["commands"]!!.jsonArray.single().jsonObject
        val values = cmd["values"]!!.jsonObject
        assertEquals("Start with the W-2s", values["kickoffNote"]!!.jsonPrimitive.content)
        assertEquals("p_1", values["project"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals("3", values["project"]!!.jsonObject["expectedRevision"]!!.jsonPrimitive.content)
    }

    @Test fun `a create with due date, opening date, and waiting-on batches into one envelope`() {
        val env = envelope(
            Intent.Create(
                taskId = "t_new01",
                title = "Taxes",
                notes = null,
                taskType = "plan",
                kickoffNote = "Start with W-2s",
                projectId = "p_1",
                dueDate = "2026-11-10T12:00:00Z",
                dueAllDay = true,
                availableFrom = """{"kind":"date","date":"2026-11-02","timezone":"UTC"}""",
                waitingOn = listOf("t_aaaaa"),
            ),
            base = null,
            row = null,
        )
        assertEquals("7", env["expectedStructuralRevision"]!!.jsonPrimitive.content)
        val cmds = env["commands"]!!.jsonArray.map { it.jsonObject }
        assertEquals(listOf("task.create", "task.due.set", "task.dates.set", "link.add"), cmds.map { it["kind"]!!.jsonPrimitive.content })
        assertEquals("1", cmds[1]["expectedRevision"]!!.jsonPrimitive.content)
        assertEquals("1", cmds[2]["expectedRevision"]!!.jsonPrimitive.content)
        assertEquals("t_aaaaa", cmds[3]["from"]!!.jsonPrimitive.content)
        assertEquals("t_new01", cmds[3]["to"]!!.jsonPrimitive.content)
        assertEquals("7", cmds[3]["expectedStructuralRevision"]!!.jsonPrimitive.content)
    }

    @Test fun `an old queued create without optional fields still deserializes`() {
        val old = AlongsideApi.json.decodeFromString(
            Intent.serializer(),
            """{"type":"task.create","taskId":"t_aaaaa","title":"x","notes":null,"taskType":"action"}""",
        ) as Intent.Create
        assertNull(old.kickoffNote)
        assertNull(old.projectId)
        assertNull(old.dueDate)
        assertTrue(old.waitingOn.isEmpty())
    }

    @Test fun `setDates preserves untouched deadline and refuses corrupt server dates`() {
        val env = envelope(
            Intent.SetDates("t_aaaaa", setAvailableFrom = true, availableFrom = """{"kind":"date","date":"2026-11-02","timezone":"America/Los_Angeles"}"""),
            1,
            row("""{"kind":"date","date":"2026-12-01","timezone":"America/Los_Angeles"}"""),
        )
        val values = env["commands"]!!.jsonArray.single().jsonObject["values"]!!.jsonObject
        assertEquals("2026-11-02", values["availableFrom"]!!.jsonObject["date"]!!.jsonPrimitive.content)
        assertEquals("2026-12-01", values["deadline"]!!.jsonObject["date"]!!.jsonPrimitive.content)

        try {
            envelope(Intent.SetDates("t_aaaaa", setAvailableFrom = true, availableFrom = """{"kind":"date","date":"2026-11-02","timezone":"UTC"}"""), 1, row("not json"))
            fail("an unreadable deadline is not overwritten")
        } catch (_: EnvelopeRefused) {}
    }

    @Test fun `waiting-on and opening-day commands queued by older builds still send`() {
        val block = envelope(Intent.Block("t_aaaaa", "t_bbbbb"), null)["commands"]!!.jsonArray.single().jsonObject
        assertEquals("link.add", block["kind"]!!.jsonPrimitive.content)
        assertEquals("t_bbbbb", block["from"]!!.jsonPrimitive.content)
        assertEquals("t_aaaaa", block["to"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, block["expectedRevision"])

        val opens = envelope(
            Intent.SetAvailableFrom("t_aaaaa", "2026-11-02", "America/Los_Angeles"),
            1,
            row("""{"kind":"date","date":"2026-12-01","timezone":"America/Los_Angeles"}"""),
        )["commands"]!!.jsonArray.single().jsonObject
        assertEquals("task.dates.set", opens["kind"]!!.jsonPrimitive.content)
        val values = opens["values"]!!.jsonObject
        assertEquals("2026-11-02", values["availableFrom"]!!.jsonObject["date"]!!.jsonPrimitive.content)
        assertEquals("2026-12-01", values["deadline"]!!.jsonObject["date"]!!.jsonPrimitive.content)
    }

    @Test fun `overlay shows project, due date, opening day, kickoff, and waiting-on links from one create`() {
        val ops = listOf(
            QueuedOp(
                1,
                "c_1",
                Intent.Create(
                    taskId = "t_new01",
                    title = "Taxes",
                    notes = null,
                    taskType = "plan",
                    kickoffNote = "Start with W-2s",
                    projectId = "p_1",
                    dueDate = "2026-11-10T12:00:00Z",
                    dueAllDay = true,
                    availableFrom = """{"kind":"date","date":"2026-11-02","timezone":"UTC"}""",
                    waitingOn = listOf("t_aaaaa", "t_gone1"),
                ),
                null,
                "2026-10-29T00:00:00Z",
            ),
        )
        val base = CanonicalView(listOf(row()), emptyList(), emptyList())
        val view = overlay(base, ops, null)
        val task = view.workspace.task("t_new01")!!
        assertEquals("Start with W-2s", task.kickoff_note)
        assertEquals("p_1", task.project_id)
        assertEquals("2026-11-10T12:00:00Z", task.due_date)
        assertEquals("""{"kind":"date","date":"2026-11-02","timezone":"UTC"}""", task.available_from)
        assertEquals(listOf("t_aaaaa"), view.workspace.links.filter { it.to_task_id == "t_new01" }.map { it.from_task_id })
        assertEquals(listOf(null), view.outcomes)
    }
}

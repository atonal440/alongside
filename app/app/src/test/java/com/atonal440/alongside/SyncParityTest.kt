package com.atonal440.alongside

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.DeferKind
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyCatchUp
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.SavedFilter
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskType
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.MemorySyncStore
import com.atonal440.alongside.data.sync.RetainedReason
import com.atonal440.alongside.data.sync.SyncApi
import com.atonal440.alongside.data.sync.SyncCursor
import com.atonal440.alongside.data.sync.SyncEngine
import com.atonal440.alongside.data.sync.SyncStatus
import com.atonal440.alongside.domain.StoredQuery
import com.atonal440.alongside.domain.readStoredQuery
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Instant

/** Runs `shared/sync-parity-cases.json` through the real engine; `syncParity.test.ts` does the same in the PWA. */
class SyncParityTest {
    private val json = AlongsideApi.json
    private val fixture = json.parseToJsonElement(checkNotNull(javaClass.classLoader?.getResource("sync-parity-cases.json")).readText()).jsonObject
    private val templates = fixture.getValue("templates").jsonObject

    private fun merge(base: JsonObject, over: JsonObject): JsonObject = JsonObject(
        base + over.mapValues { (key, value) -> (base[key] as? JsonObject)?.let { inner -> (value as? JsonObject)?.let { merge(inner, it) } } ?: value },
    )

    /** `{"$like": "task", …}` is the named template with the rest laid over it. */
    private fun expand(value: JsonElement): JsonElement = when (value) {
        is JsonArray -> JsonArray(value.map(::expand))
        is JsonObject -> {
            val own = JsonObject(value.filterKeys { it != LIKE }.mapValues { expand(it.value) })
            value[LIKE]?.let { merge(templates.getValue(it.jsonPrimitive.content).jsonObject, own) } ?: own
        }
        else -> value
    }

    @Test fun `the engine does what the shared cases say`() {
        val scenarios = fixture.getValue("scenarios").jsonArray
        assertTrue("fixture should not be empty", scenarios.size > 30)
        val failures = scenarios.mapNotNull { raw ->
            val scenario = expand(raw).jsonObject
            runCatching { Run(scenario).all() }.exceptionOrNull()?.let { "${scenario.str("name")}\n    $it" }
        }
        assertEquals("${failures.size} of ${scenarios.size} shared cases failed:\n" + failures.joinToString("\n"), 0, failures.size)
    }

    private inner class Run(private val scenario: JsonObject) {
        private val server = ScriptedServer()
        private val store = MemorySyncStore()
        private val engine = SyncEngine(store, { server }, { Instant.parse("2026-10-02T09:00:00Z") }, Dispatchers.Unconfined)

        /** Command ids in the order they were queued: the fixture calls them 1, 2, 3… */
        private val commandIds = ArrayList<String>()
        private fun noteQueued() = store.state?.queue.orEmpty().forEach { if (it.commandId !in commandIds) commandIds += it.commandId }
        private fun number(commandId: String) = commandIds.indexOf(commandId) + 1

        fun all() = runBlocking {
            engine.load("https://parity.test")
            scenario["start"]?.let { start ->
                sync(listOf(buildJsonObject { put("call", "snapshot"); put("reply", buildJsonObject { put("snapshot", start); put("at", 10) }) }), "idle", "start")
            }
            scenario.getValue("steps").jsonArray.forEachIndexed { index, raw ->
                val step = raw.jsonObject
                val at = "step ${index + 1}"
                when {
                    "commit" in step -> { engine.commit(step.getValue("commit").jsonArray.map { intent(it.jsonObject) }); noteQueued() }
                    "sync" in step -> sync(step.getValue("sync").jsonArray.map { it.jsonObject }, step.str("ends")!!, at)
                    "retry" in step -> { engine.retryRetained(retained(step.getValue("retry").jsonPrimitive.int)); noteQueued() }
                    "discard" in step -> engine.discardRetained(retained(step.getValue("discard").jsonPrimitive.int))
                    "expect" in step -> expect(step.getValue("expect").jsonObject, at)
                    else -> throw AssertionError("$at: unknown step ${step.keys}")
                }
            }
        }

        private fun retained(command: Int): Long = store.state!!.retained.single { number(it.op.commandId) == command }.id

        private suspend fun sync(exchanges: List<JsonObject>, ends: String, at: String) {
            server.at = at
            server.waiting = ArrayDeque(exchanges)
            engine.sync()
            assertEquals("$at: requests never made", emptyList<JsonObject>(), server.waiting.toList())
            assertEquals("$at: ends (${engine.status.value})", ends, if (engine.status.value == SyncStatus.Idle) "idle" else "failed")
        }

        private fun expect(want: JsonObject, at: String) {
            assertEquals("$at: unknown expectations", emptySet<String>(), want.keys - setOf("queue", "retained", "tasks", "projects", "duties", "tags", "filters", "links"))
            val state = checkNotNull(store.state)
            want["queue"]?.let { expected ->
                matches("$at: queue", expected, JsonArray(state.queue.map { op ->
                    buildJsonObject { put("command", number(op.commandId)); put("base", op.base); put("attempts", op.attempts) }
                }))
            }
            want["retained"]?.let { expected ->
                matches("$at: retained", expected, JsonArray(state.retained.map { r ->
                    JsonObject(json.encodeToJsonElement<RetainedReason>(r.reason).jsonObject.mapKeys { if (it.key == "type") "kind" else it.key } + ("command" to JsonPrimitive(number(r.op.commandId))))
                }))
            }
            val ws = engine.workspace.value
            want["tasks"]?.let { rows("$at: tasks", it.jsonObject, ws.tasks.associate { t -> t.id to json.encodeToJsonElement<Task>(t) }) }
            want["projects"]?.let { rows("$at: projects", it.jsonObject, ws.projects.associate { p -> p.id to json.encodeToJsonElement<Project>(p) }) }
            want["duties"]?.let { rows("$at: duties", it.jsonObject, ws.duties.associate { d -> d.id to json.encodeToJsonElement<Duty>(d) }) }
            want["tags"]?.let { rows("$at: tags", it.jsonObject, ws.tags.associate { t -> t.id to json.encodeToJsonElement<Tag>(t) }) }
            want["filters"]?.let { rows("$at: filters", it.jsonObject, ws.filters.associate { f -> f.id to json.encodeToJsonElement<SavedFilter>(f) }) }
            want["links"]?.let { expected ->
                assertEquals("$at: links", expected.jsonArray.map { it.toString() }.sorted(),
                    ws.links.map { JsonArray(listOf(JsonPrimitive(it.from_task_id), JsonPrimitive(it.to_task_id), JsonPrimitive(it.link_type.wireValue))).toString() }.sorted())
            }
        }

        private fun rows(at: String, want: JsonObject, actual: Map<String, JsonElement>) {
            assertEquals(at, want.keys.sorted(), actual.keys.sorted())
            matches(at, want, JsonObject(actual))
        }

        /** Every field [want] names has that value; arrays match item for item. */
        private fun matches(at: String, want: JsonElement, actual: JsonElement?) {
            when (want) {
                is JsonObject -> want.forEach { (key, value) -> matches("$at.$key", value, (actual as? JsonObject)?.get(key)) }
                is JsonArray -> {
                    assertEquals("$at: size of $actual", want.size, (actual as? JsonArray)?.size)
                    want.forEachIndexed { i, value -> matches("$at[$i]", value, (actual as JsonArray)[i]) }
                }
                else -> assertEquals(at, want, actual)
            }
        }

        private inner class ScriptedServer : SyncApi {
            var at = ""
            var waiting = ArrayDeque<JsonObject>()

            /** What the fixture says the server answers to [call], after [check] has compared the request with it. */
            private fun answer(call: String, check: (JsonObject) -> Unit): JsonElement {
                val next = waiting.removeFirstOrNull() ?: throw AssertionError("$at: unexpected $call request")
                assertEquals("$at: request", next.str("call"), call)
                check(next)
                val reply = next.getValue("reply")
                if (reply == JsonPrimitive("lost")) throw IOException("connection lost")
                val status = (reply as? JsonObject)?.get("status")?.jsonPrimitive?.int ?: return reply
                val body = reply.str("text") ?: (reply["error"]?.let { buildJsonObject { put("contractVersion", 2); put("error", it) } } ?: reply.getValue("body")).toString()
                if (status !in 200..299) throw AlongsideApi.refusal(status, body)
                return JsonPrimitive(body)
            }

            /** A scripted 2xx body goes through the real parser; the shorthand replies are built by [build]. */
            private fun reply(answer: JsonElement, build: (JsonObject) -> JsonObject): JsonObject =
                if (answer is JsonObject) build(answer) else AlongsideApi.parse(answer.jsonPrimitive.content)

            private fun cursor(sequence: Long) = buildJsonObject { put("epoch", 1); put("sequence", sequence) }

            override suspend fun snapshot() = reply(answer("snapshot") {}) { r ->
                buildJsonObject {
                    put("contractVersion", 2); put("cursor", cursor(r.long("at"))); put("structuralRevision", 1); put("entities", r.getValue("snapshot"))
                }
            }

            override suspend fun delta(cursor: SyncCursor, watermark: SyncCursor?, limit: Int) = reply(answer("delta") { want ->
                assertEquals("$at: delta cursor", SyncCursor(1, want.long("from")), cursor)
                assertEquals("$at: delta watermark", want["watermark"]?.let { SyncCursor(1, it.jsonPrimitive.long) }, watermark)
                assertEquals("$at: delta limit", 500, limit)
            }) { r ->
                buildJsonObject {
                    put("contractVersion", 2); put("from", cursor(cursor.sequence)); put("cursor", cursor(r.long("to"))); put("watermark", cursor(r.long("watermark")))
                    put("hasMore", r.long("to") < r.long("watermark"))
                    put("changes", JsonArray(r.getValue("delta").jsonArray.map { change -> buildJsonObject { put("sequence", change.jsonArray[0]); put("entity", change.jsonArray[1]) } }))
                }
            }

            override suspend fun entity(entity: String, id: String) = reply(answer("entity") { want ->
                assertEquals("$at: entity request", "${want.str("entity")} ${want.str("id")}", "$entity $id")
            }) { r ->
                val found = r["found"] as? JsonObject
                buildJsonObject {
                    put("contractVersion", 2); put("entity", entity); put("id", id); put("structuralRevision", r.getValue("structural"))
                    put("row", found?.get("row") ?: JsonNull)
                    put("version", found?.let { buildJsonObject { put("revision", it.getValue("revision")); put("deletedAt", it.getValue("deletedAt")) } } ?: JsonNull)
                }
            }

            override suspend fun applyChanges(envelope: JsonObject) {
                answer("changes") { want ->
                    val expected = buildJsonObject {
                        put("contractVersion", 2); put("commandId", commandIds[want.getValue("command").jsonPrimitive.int - 1]); put("actor", "user"); put("commands", want.getValue("commands"))
                    }
                    assertEquals("$at: changes request", expected, envelope)
                }
            }
        }
    }

    /** The fixture spells intents the PWA's way (`IntentSchema`). */
    private fun intent(raw: JsonObject): Intent {
        val id = raw.str("id").orEmpty()
        fun text(key: String) = raw.str(key)
        fun type() = json.decodeFromJsonElement<TaskType>(raw.getValue("taskType"))
        fun catchUp() = json.decodeFromJsonElement<DutyCatchUp>(raw.getValue("catchUp"))
        fun priority() = raw["priority"]?.let { json.decodeFromJsonElement<Priority>(it) }
        fun estimate() = raw["estimateMinutes"]?.jsonPrimitive?.intOrNull
        fun steps() = raw["steps"]?.let { json.decodeFromJsonElement<List<com.atonal440.alongside.data.DutyStep>>(it) }
        fun ids(key: String) = raw[key]?.jsonArray?.map { it.jsonPrimitive.content }
        fun position() = raw["position"]?.jsonPrimitive?.doubleOrNull
        fun query() = raw["query"]?.let { (readStoredQuery(it.toString()) as StoredQuery.Read).query }
        fun linkType() = json.decodeFromJsonElement<LinkType>(raw.getValue("linkType"))
        return when (val kind = text("kind")) {
            "task.create" -> Intent.Create(id, text("title")!!, text("notes"), type(), text("kickoffNote"), text("projectId"), parentId = text("parentId"), position = position())
            "task.content" -> Intent.SetContent(id, text("title"), "notes" in raw, text("notes"), "kickoffNote" in raw, text("kickoffNote"), "sessionLog" in raw, text("sessionLog"))
            "task.type" -> Intent.SetType(id, type())
            "task.priority" -> Intent.SetPriority(id, priority()!!)
            "task.estimate" -> Intent.SetEstimate(id, estimate())
            "task.tags" -> Intent.SetTags(id, ids("add")!!, ids("remove")!!)
            "tag.create" -> Intent.CreateTag(id, text("title")!!)
            "tag.title" -> Intent.RenameTag(id, text("title")!!)
            "tag.delete" -> Intent.DeleteTag(id)
            "filter.create" -> Intent.CreateFilter(id, text("title")!!, position(), query()!!)
            "filter.edit" -> Intent.EditFilter(id, text("title"), position(), query(), text("after"))
            "filter.delete" -> Intent.DeleteFilter(id)
            "task.project" -> Intent.SetProject(id, text("projectId"))
            "task.parent" -> Intent.SetParent(id, text("parentId"), position())
            "project.create" -> Intent.CreateProject(id, text("title")!!, text("parentId"), position())
            "project.title" -> Intent.RenameProject(id, text("title")!!)
            "project.parent" -> Intent.SetProjectParent(id, text("parentId"), position())
            "project.status" -> Intent.SetProjectStatus(id, json.decodeFromJsonElement<ProjectStatus>(raw.getValue("status")))
            "project.delete" -> Intent.DeleteProject(id)
            "task.schedule" -> {
                // Android always sets both halves of a due date together.
                raw.getValue("dueDate")
                Intent.SetDue(id, text("dueDate"), raw.getValue("dueAllDay").jsonPrimitive.booleanOrNull)
            }
            "task.dates" -> Intent.SetDates(id, "availableFrom" in raw, text("availableFrom"), "deadline" in raw, text("deadline"))
            "task.defer" -> raw.getValue("defer").jsonObject.let { Intent.Defer(id, json.decodeFromJsonElement<DeferKind>(it.getValue("kind")), it.str("until")) }
            "task.focus" -> Intent.Focus(id, text("focusedUntil"))
            "task.reopen" -> Intent.Reopen(id)
            "task.complete" -> Intent.Complete(id, text("successorId"))
            "task.delete" -> Intent.Delete(id)
            "link.add" -> Intent.AddLink(text("from")!!, text("from")!!, text("to")!!, linkType())
            "link.remove" -> Intent.RemoveLink(text("from")!!, text("from")!!, text("to")!!, linkType())
            "duty.create" -> Intent.CreateDuty(id, text("title")!!, text("notes"), type(), text("projectId"), catchUp(), text("rrule")!!, text("dtstart")!!, text("timezone"), text("kickoffNote"), priority(), "estimateMinutes" in raw, estimate(), ids("tagIds"), steps(), text("leadDays")?.toInt())
            "duty.content" -> Intent.SetDutyContent(id, text("title")!!, text("notes"), type(), catchUp(), priority(), "estimateMinutes" in raw, estimate(), ids("tagIds"), steps(), text("leadDays")?.toInt())
            "duty.status" -> Intent.SetDutyStatus(id, json.decodeFromJsonElement<DutyStatus>(raw.getValue("status")))
            "duty.next" -> Intent.SetDutyNext(id, text("notBefore")!!, text("next"))
            "duty.start" -> Intent.StartDuty(id, text("taskId")!!, text("occurrenceAt")!!, text("next"), text("ends").toBoolean())
            else -> throw AssertionError("This runner has no Android intent for $kind")
        }
    }

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull
    private fun JsonObject.long(key: String): Long = getValue(key).jsonPrimitive.long

    private companion object {
        const val LIKE = "\$like"
    }
}

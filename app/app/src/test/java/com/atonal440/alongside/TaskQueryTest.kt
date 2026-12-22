package com.atonal440.alongside

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLink
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.StoredQuery
import com.atonal440.alongside.domain.find
import com.atonal440.alongside.domain.readStoredQuery
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

/** The cases the PWA and the worker run too: `shared/task-query-cases.json`. */
class TaskQueryTest {
    private val fixture = javaClass.classLoader!!.getResourceAsStream("task-query-cases.json")!!
        .use { AlongsideApi.json.parseToJsonElement(it.reader().readText()) }.jsonObject

    private fun text(name: String) = fixture.getValue(name).jsonPrimitive.content
    private fun JsonElement?.ids() = (this as? JsonArray).orEmpty().map { it.jsonPrimitive.content }

    private val board = Board(
        Workspace(
            tasks = AlongsideApi.json.decodeFromJsonElement<List<Task>>(fixture.getValue("tasks")),
            projects = AlongsideApi.json.decodeFromJsonElement<List<Project>>(fixture.getValue("projects")),
            tags = AlongsideApi.json.decodeFromJsonElement<List<Tag>>(fixture.getValue("tags")),
            links = AlongsideApi.json.decodeFromJsonElement<List<TaskLink>>(fixture.getValue("links")),
        ),
        Instant.parse(text("now")),
        ZoneId.of(text("timezone")),
    )

    @Test
    fun `a query finds what the shared cases say`() {
        for (case in fixture.getValue("cases").jsonArray.map { it.jsonObject }) {
            val name = case.getValue("name").jsonPrimitive.content
            val stored = JsonObject(mapOf("version" to JsonPrimitive(1)) + case.getValue("query").jsonObject).toString()
            val query = (readStoredQuery(stored) as? StoredQuery.Read ?: error("$name: can't read $stored")).query
            val result = board.find(query)
            assertEquals(name, case["finds"].ids(), result.tasks.map { it.task.id })
            val missing = case["missing"]?.jsonObject
            assertEquals(name, missing?.get("projects").ids(), result.missingProjects)
            assertEquals(name, missing?.get("tags").ids(), result.missingTags)
            assertEquals(name, case["needsEdit"]?.jsonPrimitive?.boolean ?: false, result.needsEdit)
        }
    }

    @Test
    fun `a stored query is read exactly or not at all`() {
        for (case in fixture.getValue("stored").jsonArray.map { it.jsonObject }) {
            val json = case.getValue("json").jsonPrimitive.content
            val reads = when (readStoredQuery(json)) {
                is StoredQuery.Read -> "ok"
                StoredQuery.Newer -> "newer"
                StoredQuery.Unreadable -> "unreadable"
            }
            assertEquals(json, case.getValue("reads").jsonPrimitive.content, reads)
        }
        assertEquals(StoredQuery.Unreadable, readStoredQuery("not json"))
    }
}

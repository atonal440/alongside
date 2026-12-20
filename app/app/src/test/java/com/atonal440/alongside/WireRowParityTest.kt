package com.atonal440.alongside

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLink
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

/** Validates Android wire models against `shared/wire-row-parity-cases.json`. */
class WireRowParityTest {
    private val fixture: JsonObject by lazy {
        val stream = checkNotNull(javaClass.classLoader?.getResourceAsStream("wire-row-parity-cases.json")) {
            "wire-row-parity-cases.json missing from test resources"
        }
        AlongsideApi.json.parseToJsonElement(stream.bufferedReader().readText()).jsonObject
    }

    private fun <T> checkGroup(key: String, serializer: KSerializer<T>) {
        val valid = fixture["valid"]!!.jsonObject[key]!!.jsonArray
        for (element in valid) {
            val entry = element.jsonObject
            val name = entry["name"]!!.jsonPrimitive.content
            val row = entry["row"]!!.jsonObject
            val decoded = AlongsideApi.json.decodeFromJsonElement(serializer, row)
            val reencoded = AlongsideApi.json.encodeToString(serializer, decoded)
            val roundTripped = AlongsideApi.json.decodeFromString(serializer, reencoded)
            assertEquals("$key valid round-trip failed: $name", decoded, roundTripped)
        }

        val invalid = fixture["invalid"]!!.jsonObject[key]!!.jsonArray
        for (element in invalid) {
            val entry = element.jsonObject
            val name = entry["name"]!!.jsonPrimitive.content
            val row = entry["row"]!!.jsonObject
            try {
                AlongsideApi.json.decodeFromJsonElement(serializer, row)
                fail("$key invalid case unexpectedly decoded: $name")
            } catch (_: SerializationException) {
                // expected
            }
        }
    }

    @Test fun `task rows match shared wire parity fixture`() = checkGroup("tasks", Task.serializer())
    @Test fun `project rows match shared wire parity fixture`() = checkGroup("projects", Project.serializer())
    @Test fun `duty rows match shared wire parity fixture`() = checkGroup("duties", Duty.serializer())
    @Test fun `link rows match shared wire parity fixture`() = checkGroup("links", TaskLink.serializer())
}

package com.atonal440.alongside.domain

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.datetime.LocalDateTime
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Runs the shared spec table on the JVM. `scripts/spec.mjs` runs the same file against the compiled JavaScript. */
class QuickAddSpecTest {
    private val fixture = Json.parseToJsonElement(File("../app/app/src/test/resources/quickadd-parse-cases.json").readText()).jsonObject
    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

    @Test fun everySharedCaseParsesToTheExpectedResult() {
        val defaultNow = LocalDateTime.parse(fixture.getValue("now").jsonPrimitive.content)
        val cases = fixture.getValue("cases").jsonArray
        assertTrue(cases.size > 100)
        val failures = cases.mapNotNull { element ->
            val c = element.jsonObject
            val now = c.str("now")?.let(LocalDateTime::parse) ?: defaultNow
            val p = QuickAddParser.parse(c.getValue("in").jsonPrimitive.content, now)
            val actual = listOf(p.date?.toString(), p.time?.toString(), p.recurrence, p.rest)
            val expected = listOf(c.str("date"), c.str("time"), c.str("recurrence"), c.str("rest"))
            if (actual == expected) null else "${c.str("in")}  [now $now]\n    expected $expected\n    actual   $actual"
        }
        assertEquals(0, failures.size, "${failures.size} of ${cases.size} shared cases failed:\n" + failures.joinToString("\n"))
    }
}

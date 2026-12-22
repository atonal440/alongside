package com.atonal440.alongside

import com.atonal440.alongside.domain.QuickAddMarks
import com.atonal440.alongside.domain.QuickAddMarks.Marks
import com.atonal440.alongside.domain.QuickAddMarks.Name
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runs the shared spec for the typed marks (`shared/quickadd/quickadd-mark-cases.json`), as the PWA's tests do. */
class QuickAddMarksTest {
    private val fixture = Json.parseToJsonElement(checkNotNull(javaClass.classLoader.getResource("quickadd-mark-cases.json")).readText()).jsonObject

    private fun JsonObject.names(key: String) = getValue(key).jsonArray.map { Name(it.jsonObject.str("id")!!, it.jsonObject.str("title")!!) }
    private fun JsonObject.str(key: String): String? = this[key]?.jsonPrimitive?.content
    private fun JsonObject.list(key: String): List<String> = this[key]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()

    @Test fun `every shared case reads to the expected marks and rest`() {
        val cases = fixture.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue("fixture should not be empty", cases.size > 40)
        val failures = cases.mapNotNull { c ->
            val expected = Marks(c.str("project"), c.list("tags"), c.list("newTags"), c.str("priority"), c["estimate"]?.jsonPrimitive?.int, c.str("rest")!!)
            val actual = QuickAddMarks.read(c.str("in")!!, fixture.names("projects"), fixture.names("tags"))
            if (actual == expected) null else "${c.str("in")}\n    expected $expected\n    actual   $actual"
        }
        assertEquals("${failures.size} of ${cases.size} shared cases failed:\n" + failures.joinToString("\n"), 0, failures.size)
    }
}

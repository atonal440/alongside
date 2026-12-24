package com.atonal440.alongside

import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.ai.ModelFields
import com.atonal440.alongside.domain.QuickAddDraft
import com.atonal440.alongside.domain.QuickAddParser
import com.atonal440.alongside.domain.sharedDraft
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime

class SharedTextTest {
    private fun check(title: String, notes: String, text: String?, subject: String? = null) =
        assertEquals(QuickAddDraft(title = title, notes = notes, sharedNotes = notes), sharedDraft(text, subject))

    @Test
    fun `a page keeps its name as the title and its address in the notes`() =
        check("Leek soup", "https://example.com/soup", "https://example.com/soup", "Leek\n soup ")

    @Test
    fun `a sentence with a link gives the title its words and the notes all of it`() =
        check("Look at this", "Look at this: https://example.com/a", "Look at this: https://example.com/a")

    @Test
    fun `a bare link is named by its address`() =
        check("example.com/recipes/soup", "https://www.example.com/recipes/soup/?utm=1#top", "https://www.example.com/recipes/soup/?utm=1#top")

    @Test
    fun `one plain line needs no notes`() = check("Buy leeks", "", " Buy leeks\n")

    @Test
    fun `a quoted selection loses its quotes in the title and keeps its link`() =
        check("Simmer for an hour", "\"Simmer for an hour\"\n https://example.com/soup", "\"Simmer for an hour\"\n https://example.com/soup")

    @Test
    fun `several lines are titled by the first with words`() =
        check("Shopping", "---\nShopping\nleeks\npotatoes", "---\r\nShopping\r\nleeks\r\npotatoes")

    @Test
    fun `dates in shared text are left as words`() = check("Black Friday starts tomorrow", "", "Black Friday starts tomorrow")

    @Test
    fun `nothing shared leaves the sheet empty`() {
        check("", "", null)
        check("", "", "  ", "")
    }

    @Test
    fun `a selection too long to keep whole still ends in its link`() {
        val d = sharedDraft("\"${"word ".repeat(3_000)}\"\n https://example.com/article", null)
        assertTrue(d.canSave)
        assertTrue(d.notes.endsWith("word…\n\nhttps://example.com/article"))
    }

    @Test
    fun `saying when keeps what was shared, and saying what keeps the page's name`() {
        val page = sharedDraft("https://example.com/soup", "Leek soup")
        val now = LocalDateTime.of(2026, 10, 29, 9, 0)
        val dated = page.applyParsed(QuickAddParser.parse("tomorrow at 2pm", now))
        assertEquals("Leek soup", dated.title)
        assertEquals(now.toLocalDate().plusDays(1), dated.date)
        val named = page.applyParsed(QuickAddParser.parse("cook this tomorrow", now))
        assertEquals("cook this", named.title)
        assertEquals("Leek soup\n\nhttps://example.com/soup", named.notes)
        assertEquals(named.notes, named.applyModel(ModelFields("Cook this", null, plan = false), named.title, named.notes, false).notes)
    }

    @Test
    fun `details the model takes out of the title join the notes`() {
        val page = sharedDraft("https://example.com/soup", "Leek soup")
        val read = page.applyModel(ModelFields("Cook this", "Use the old leeks", plan = false), page.title, page.notes, false)
        assertEquals("Use the old leeks\n\nhttps://example.com/soup", read.notes)
    }

    @Test
    fun `renaming a long share leaves it short enough to save`() {
        val now = LocalDateTime.of(2026, 10, 29, 9, 0)
        val long = sharedDraft("word ".repeat(3_000), null)
        val renamed = long.applyParsed(QuickAddParser.parse("read this tomorrow", now))
        assertEquals(long.notes, renamed.notes)
        val page = sharedDraft("word ".repeat(3_000) + "https://example.com/a", "A page").applyParsed(QuickAddParser.parse("read this tomorrow", now))
        assertTrue(page.canSave)
        assertTrue(page.notes.startsWith("A page\n\nword") && page.notes.endsWith("https://example.com/a"))
    }

    @Test
    fun `notes typed on a long share are never cut`() {
        val edited = sharedDraft("word ".repeat(3_000), "A page").let { it.copy(notes = it.notes.dropLast(5) + " ask Sam") }
        val renamed = edited.applyParsed(QuickAddParser.parse("read this tomorrow", LocalDateTime.of(2026, 10, 29, 9, 0)))
        assertTrue(renamed.notes.startsWith("A page") && renamed.notes.endsWith("ask Sam"))
    }

    @Test
    fun `long text is cut to what can be saved, and a cut title stays whole in the notes`() {
        val long = sharedDraft("word ".repeat(5_000), null)
        assertTrue(long.canSave)
        assertTrue(long.title.length <= 120 && long.title.endsWith("word…"))
        assertEquals(TaskLimits.NOTES_MAX, long.notes.length.coerceAtLeast(TaskLimits.NOTES_MAX))
        val name = "name ".repeat(40).trim()
        assertEquals("$name\n\nhttps://example.com", sharedDraft("https://example.com", name).notes)
        assertFalse(sharedDraft("😀".repeat(200), null).title.dropLast(1).last().isHighSurrogate())
    }
}

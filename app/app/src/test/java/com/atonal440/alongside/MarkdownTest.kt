package com.atonal440.alongside

import com.atonal440.alongside.domain.MarkdownBlock
import com.atonal440.alongside.domain.MarkdownInline
import com.atonal440.alongside.domain.extractLinks
import com.atonal440.alongside.domain.inlinePlainText
import com.atonal440.alongside.domain.isSafeUrl
import com.atonal440.alongside.domain.parseMarkdown
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTest {
    @Test
    fun `parses headings, dividers, quotes, code blocks, lists, and checklists`() {
        val md = """
            # Main title ##
            Paragraph line 1
            line 2

            ---

            - [ ] First unchecked
            - [x] Second checked
              * Nested item
            1. Ordered one
            2) Ordered two

            > Quoted **text**
            > > Nested quote

            ```kotlin
            val x = 1
            ```
        """.trimIndent()

        val blocks = parseMarkdown(md)
        assertTrue(blocks[0] is MarkdownBlock.Heading)
        val h = blocks[0] as MarkdownBlock.Heading
        assertEquals(1, h.level)
        assertEquals("Main title", inlinePlainText(h.inlines))

        val p = blocks[1] as MarkdownBlock.Paragraph
        assertEquals(
            listOf(
                MarkdownInline.Text("Paragraph line 1"),
                MarkdownInline.LineBreak,
                MarkdownInline.Text("line 2"),
            ),
            p.inlines,
        )

        assertEquals(MarkdownBlock.Divider, blocks[2])

        val todo1 = blocks[3] as MarkdownBlock.BulletItem
        assertEquals(0, todo1.indent)
        assertEquals(false, todo1.checked)
        assertEquals("First unchecked", inlinePlainText(todo1.inlines))

        val todo2 = blocks[4] as MarkdownBlock.BulletItem
        assertEquals(true, todo2.checked)

        val nested = blocks[5] as MarkdownBlock.BulletItem
        assertEquals(1, nested.indent)
        assertEquals(null, nested.checked)

        val ord1 = blocks[6] as MarkdownBlock.OrderedItem
        assertEquals(1, ord1.number)
        val ord2 = blocks[7] as MarkdownBlock.OrderedItem
        assertEquals(2, ord2.number)

        val quote = blocks[8] as MarkdownBlock.Quote
        assertTrue(quote.blocks[0] is MarkdownBlock.Paragraph)
        assertTrue(quote.blocks[1] is MarkdownBlock.Quote)

        val code = blocks[9] as MarkdownBlock.CodeBlock
        assertEquals("kotlin", code.language)
        assertEquals("val x = 1", code.code)
    }

    @Test
    fun `parses inline styles while preserving snake_case and escapes`() {
        val blocks = parseMarkdown(
            "Use `snake_case_name` with **bold**, *italic*, _also italic_, ~~old~~, ***both***, and \\*escaped\\*.",
        )
        val inlines = (blocks.single() as MarkdownBlock.Paragraph).inlines
        assertTrue(inlines.any { it is MarkdownInline.Code && it.code == "snake_case_name" })
        assertTrue(inlines.any { it is MarkdownInline.Bold && inlinePlainText(it.children) == "bold" })
        assertTrue(inlines.any { it is MarkdownInline.Italic && inlinePlainText(it.children) == "italic" })
        assertTrue(inlines.any { it is MarkdownInline.Italic && inlinePlainText(it.children) == "also italic" })
        assertTrue(inlines.any { it is MarkdownInline.Strike && inlinePlainText(it.children) == "old" })
        assertTrue(
            inlines.any {
                it is MarkdownInline.Bold &&
                    it.children.singleOrNull() is MarkdownInline.Italic &&
                    inlinePlainText(it.children) == "both"
            },
        )
        assertTrue(inlinePlainText(inlines).endsWith("*escaped*."))

        val snake = (parseMarkdown("foo_bar_baz").single() as MarkdownBlock.Paragraph).inlines
        assertEquals(listOf(MarkdownInline.Text("foo_bar_baz")), snake)
    }

    @Test
    fun `parses markdown links with balanced parens and autolinks bare urls cleanly`() {
        val blocks = parseMarkdown(
            """
            See [Oboe](https://en.wikipedia.org/wiki/Oboe_(instrument)), visit (https://example.com/docs?q=1), or www.example.org/guide!
            Email mailto:hello@example.com for help.
            """.trimIndent(),
        )
        val links = extractLinks(blocks)
        assertEquals(
            listOf(
                "https://en.wikipedia.org/wiki/Oboe_(instrument)",
                "https://example.com/docs?q=1",
                "https://www.example.org/guide",
                "mailto:hello@example.com",
            ),
            links.map { it.url },
        )
        assertEquals("Oboe", links[0].label)
        assertEquals("en.wikipedia.org", links[0].displayHost)
        assertEquals("example.org/guide", links[2].label)
        assertEquals("example.org", links[2].displayHost)
        assertEquals("hello@example.com", links[3].label)
    }

    @Test
    fun `enforces safe url schemes and deduplicates extracted links`() {
        assertTrue(isSafeUrl("https://example.com"))
        assertTrue(isSafeUrl("http://localhost:8787/test"))
        assertTrue(isSafeUrl("mailto:user@example.com"))
        assertFalse(isSafeUrl("javascript:alert(1)"))
        assertFalse(isSafeUrl("data:text/html,hi"))
        assertFalse(isSafeUrl("file:///etc/passwd"))
        assertFalse(isSafeUrl("intent://scan"))
        assertFalse(isSafeUrl("https://"))

        val blocks = parseMarkdown(
            "Bad [click me](javascript:alert(1)) and duplicate [Docs](https://example.com/a) plus https://example.com/a.",
        )
        val p = blocks.single() as MarkdownBlock.Paragraph
        assertTrue(inlinePlainText(p.inlines).contains("click me"))
        val links = extractLinks(blocks)
        assertEquals(1, links.size)
        assertEquals("Docs", links.single().label)
        assertEquals("https://example.com/a", links.single().url)
    }

    @Test
    fun `bold nested inside italic keeps both styles`() {
        val block = parseMarkdown("*a **b** c*").single() as MarkdownBlock.Paragraph
        val italic = block.inlines.single() as MarkdownInline.Italic
        assertEquals("a b c", inlinePlainText(italic.children))
        assertTrue(italic.children.any { it is MarkdownInline.Bold })
    }

    @Test
    fun `emphasis closing flush against a nested span still renders`() {
        val a = (parseMarkdown("*a **b***").single() as MarkdownBlock.Paragraph).inlines.single() as MarkdownInline.Italic
        assertEquals("a b", inlinePlainText(a.children))
        assertTrue(a.children.any { it is MarkdownInline.Bold })

        val b = (parseMarkdown("**bold *italic***").single() as MarkdownBlock.Paragraph).inlines.single() as MarkdownInline.Bold
        assertEquals("bold italic", inlinePlainText(b.children))
        assertTrue(b.children.any { it is MarkdownInline.Italic })
    }
}

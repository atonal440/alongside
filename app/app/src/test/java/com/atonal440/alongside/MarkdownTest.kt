package com.atonal440.alongside

import com.atonal440.alongside.domain.extractLinks
import com.atonal440.alongside.domain.isSafeUrl
import com.atonal440.alongside.domain.normalizeLinkDestination
import com.atonal440.alongside.domain.normalizeMarkdown
import com.atonal440.alongside.domain.parseMarkdownTree
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.MarkdownTokenTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTest {
    private fun findAll(node: ASTNode, predicate: (ASTNode) -> Boolean): List<ASTNode> {
        val out = ArrayList<ASTNode>()
        fun walk(n: ASTNode) {
            if (predicate(n)) out += n
            n.children.forEach(::walk)
        }
        walk(node)
        return out
    }

    @Test
    fun `parses headings, dividers, quotes, code blocks, lists, and inline styles via GFM`() {
        val md = normalizeMarkdown(
            """
            # Main title
            Use `snake_case` with **bold**, *italic*, ~~old~~, and \*escaped\*.

            ---

            - First bullet
            - Second bullet
              - Nested bullet

            1. Ordered one
            2. Ordered two

            > Quoted **text**

            ```kotlin
            val x = 1
            ```
            """.trimIndent(),
        )
        val root = parseMarkdownTree(md)
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.ATX_1 }.isNotEmpty())
        assertTrue(findAll(root) { it.type == MarkdownTokenTypes.HORIZONTAL_RULE }.isNotEmpty())
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.UNORDERED_LIST }.size >= 2)
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.ORDERED_LIST }.isNotEmpty())
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.BLOCK_QUOTE }.isNotEmpty())
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.CODE_FENCE }.isNotEmpty())
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.STRONG }.isNotEmpty())
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.EMPH }.isNotEmpty())
        assertTrue(findAll(root) { it.type == GFMElementTypes.STRIKETHROUGH }.isNotEmpty())
        assertTrue(findAll(root) { it.type == MarkdownElementTypes.CODE_SPAN }.isNotEmpty())
    }

    @Test
    fun `extracts markdown links with balanced parens and bare GFM autolinks`() {
        val links = extractLinks(
            """
            See [Oboe](https://en.wikipedia.org/wiki/Oboe_(instrument)), visit https://example.com/docs?q=1, or www.example.org/guide!
            Email <mailto:hello@example.com> for help.
            """.trimIndent(),
        )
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
        assertEquals("https://www.example.com", normalizeLinkDestination("www.example.com"))
        assertNull(normalizeLinkDestination("javascript:alert(1)"))

        val links = extractLinks(
            "Bad [click me](javascript:alert(1)) and duplicate [Docs](https://example.com/a) plus https://example.com/a.",
        )
        assertEquals(1, links.size)
        assertEquals("Docs", links.single().label)
        assertEquals("https://example.com/a", links.single().url)
    }
}

package com.atonal440.alongside.domain

import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.MarkdownTokenTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.ast.getTextInNode
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.flavours.gfm.GFMTokenTypes
import org.intellij.markdown.parser.MarkdownParser
import java.net.URI

data class ExtractedLink(val label: String, val url: String, val displayHost: String)

private val gfmFlavour = GFMFlavourDescriptor()
private val gfmParser = MarkdownParser(gfmFlavour)

fun normalizeMarkdown(source: String): String = source.replace("\r\n", "\n").replace('\r', '\n')

fun parseMarkdownTree(normalizedSource: String): ASTNode = gfmParser.buildMarkdownTreeFromString(normalizedSource)

/** Only allows http(s) URLs with a host and mailto links with a recipient. */
fun isSafeUrl(raw: String): Boolean {
    val s = raw.trim()
    if (s.isEmpty() || s.any { it.isWhitespace() || it.isISOControl() }) return false
    val lower = s.lowercase()
    return when {
        lower.startsWith("http://") || lower.startsWith("https://") -> {
            val uri = runCatching { URI(s) }.getOrNull() ?: return false
            val scheme = uri.scheme?.lowercase()
            (scheme == "http" || scheme == "https") && !uri.host.isNullOrBlank()
        }
        lower.startsWith("mailto:") -> s.substring(7).substringBefore('?').trim().isNotEmpty()
        else -> false
    }
}

fun normalizeLinkDestination(raw: String): String? {
    val trimmed = raw.trim().removePrefix("<").removeSuffix(">")
    val url = if (trimmed.startsWith("www.", ignoreCase = true)) "https://$trimmed" else trimmed
    return url.takeIf(::isSafeUrl)
}

fun extractLinks(source: String): List<ExtractedLink> {
    if (source.isBlank()) return emptyList()
    val normalized = normalizeMarkdown(source)
    return extractLinks(parseMarkdownTree(normalized), normalized)
}

fun extractLinks(root: ASTNode, source: String): List<ExtractedLink> {
    val seen = LinkedHashSet<String>()
    val result = ArrayList<ExtractedLink>()

    fun record(rawUrl: String, rawLabel: String?) {
        val url = normalizeLinkDestination(rawUrl) ?: return
        if (!seen.add(url)) return
        val host = displayHostOf(url)
        val cleanLabel = rawLabel?.trim().orEmpty()
        val label = if (cleanLabel.isEmpty() || isSameUrl(cleanLabel, url)) shortUrlLabel(url, host) else cleanLabel
        result += ExtractedLink(label = label, url = url, displayHost = host)
    }

    fun visit(node: ASTNode) {
        when (node.type) {
            MarkdownElementTypes.INLINE_LINK -> {
                val dest = node.children.firstOrNull { it.type == MarkdownElementTypes.LINK_DESTINATION }
                    ?.getTextInNode(source)?.toString()
                val labelNode = node.children.firstOrNull { it.type == MarkdownElementTypes.LINK_TEXT }
                val label = labelNode?.getTextInNode(source)?.toString()?.removeSurrounding("[", "]")
                if (dest != null) record(dest, label)
            }
            MarkdownElementTypes.AUTOLINK -> {
                val dest = node.getTextInNode(source).toString()
                record(dest, null)
            }
            GFMTokenTypes.GFM_AUTOLINK -> {
                val dest = node.getTextInNode(source).toString()
                record(dest, null)
            }
            else -> node.children.forEach(::visit)
        }
    }

    visit(root)
    return result
}

private fun isSameUrl(label: String, url: String): Boolean {
    val normLabel = label.lowercase().removePrefix("https://").removePrefix("http://").removePrefix("mailto:").trimEnd('/')
    val normUrl = url.lowercase().removePrefix("https://").removePrefix("http://").removePrefix("mailto:").trimEnd('/')
    return normLabel == normUrl
}

private fun displayHostOf(url: String): String {
    if (url.startsWith("mailto:", ignoreCase = true)) return "email"
    return runCatching { URI(url).host?.removePrefix("www.") }.getOrNull().orEmpty().ifEmpty { url }
}

private fun shortUrlLabel(url: String, host: String): String {
    if (url.startsWith("mailto:", ignoreCase = true)) return url.substring(7).substringBefore('?')
    val uri = runCatching { URI(url) }.getOrNull() ?: return host
    val path = uri.rawPath.orEmpty().trimEnd('/')
    return if (path.isEmpty() || path == "/") host else "$host$path"
}

/** Plain text of a heading/list-marker-stripped node, skipping punctuation tokens. */
internal fun astPlainText(node: ASTNode, source: String): String = when (node.type) {
    MarkdownTokenTypes.TEXT,
    MarkdownTokenTypes.WHITE_SPACE,
    MarkdownTokenTypes.CODE_LINE,
    MarkdownTokenTypes.CODE_FENCE_CONTENT,
    -> node.getTextInNode(source).toString()
    else -> if (node.children.isEmpty()) node.getTextInNode(source).toString()
    else node.children.joinToString("") { astPlainText(it, source) }
}

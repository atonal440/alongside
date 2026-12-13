package com.atonal440.alongside.domain

import java.net.URI

sealed interface MarkdownBlock {
    data class Heading(val level: Int, val inlines: List<MarkdownInline>) : MarkdownBlock
    data class Paragraph(val inlines: List<MarkdownInline>) : MarkdownBlock
    data class BulletItem(val indent: Int, val checked: Boolean?, val inlines: List<MarkdownInline>) : MarkdownBlock
    data class OrderedItem(val indent: Int, val number: Int, val inlines: List<MarkdownInline>) : MarkdownBlock
    data class Quote(val blocks: List<MarkdownBlock>) : MarkdownBlock
    data class CodeBlock(val language: String?, val code: String) : MarkdownBlock
    data object Divider : MarkdownBlock
}

sealed interface MarkdownInline {
    data class Text(val text: String) : MarkdownInline
    data class Bold(val children: List<MarkdownInline>) : MarkdownInline
    data class Italic(val children: List<MarkdownInline>) : MarkdownInline
    data class Strike(val children: List<MarkdownInline>) : MarkdownInline
    data class Code(val code: String) : MarkdownInline
    data class Link(val label: List<MarkdownInline>, val url: String) : MarkdownInline
    data object LineBreak : MarkdownInline
}

data class ExtractedLink(val label: String, val url: String, val displayHost: String)

private const val MAX_QUOTE_DEPTH = 4
private const val MAX_INLINE_DEPTH = 6

private val headingRegex = Regex("""^(#{1,6})\s+(.*)$""")
private val bulletRegex = Regex("""^(\s*)([-*+])\s+(.*)$""")
private val orderedRegex = Regex("""^(\s*)(\d{1,9})[.)]\s+(.*)$""")
private val fenceRegex = Regex("""^\s*(`{3,}|~{3,})(.*)$""")
private val bareUrlRegex = Regex("""^(https?://|mailto:|www\.)\S+""", RegexOption.IGNORE_CASE)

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
        lower.startsWith("mailto:") -> {
            val recipient = s.substring(7).substringBefore('?').trim()
            recipient.isNotEmpty()
        }
        else -> false
    }
}

fun parseMarkdown(source: String): List<MarkdownBlock> {
    if (source.isBlank()) return emptyList()
    val normalized = source.replace("\r\n", "\n").replace('\r', '\n')
    return parseBlocks(normalized.split('\n'), depth = 0)
}

fun extractLinks(blocks: List<MarkdownBlock>): List<ExtractedLink> {
    val seen = LinkedHashSet<String>()
    val result = ArrayList<ExtractedLink>()

    fun visitInlines(inlines: List<MarkdownInline>) {
        for (inline in inlines) {
            when (inline) {
                is MarkdownInline.Link -> {
                    if (seen.add(inline.url)) {
                        val host = displayHostOf(inline.url)
                        val rawLabel = inlinePlainText(inline.label).trim()
                        val label = if (rawLabel.isEmpty() || isSameUrl(rawLabel, inline.url)) {
                            shortUrlLabel(inline.url, host)
                        } else {
                            rawLabel
                        }
                        result += ExtractedLink(label = label, url = inline.url, displayHost = host)
                    }
                    visitInlines(inline.label)
                }
                is MarkdownInline.Bold -> visitInlines(inline.children)
                is MarkdownInline.Italic -> visitInlines(inline.children)
                is MarkdownInline.Strike -> visitInlines(inline.children)
                is MarkdownInline.Text, is MarkdownInline.Code, MarkdownInline.LineBreak -> Unit
            }
        }
    }

    fun visitBlocks(list: List<MarkdownBlock>) {
        for (block in list) {
            when (block) {
                is MarkdownBlock.Heading -> visitInlines(block.inlines)
                is MarkdownBlock.Paragraph -> visitInlines(block.inlines)
                is MarkdownBlock.BulletItem -> visitInlines(block.inlines)
                is MarkdownBlock.OrderedItem -> visitInlines(block.inlines)
                is MarkdownBlock.Quote -> visitBlocks(block.blocks)
                is MarkdownBlock.CodeBlock, MarkdownBlock.Divider -> Unit
            }
        }
    }

    visitBlocks(blocks)
    return result
}

fun inlinePlainText(inlines: List<MarkdownInline>): String = buildString {
    for (inline in inlines) {
        when (inline) {
            is MarkdownInline.Text -> append(inline.text)
            is MarkdownInline.Code -> append(inline.code)
            is MarkdownInline.Bold -> append(inlinePlainText(inline.children))
            is MarkdownInline.Italic -> append(inlinePlainText(inline.children))
            is MarkdownInline.Strike -> append(inlinePlainText(inline.children))
            is MarkdownInline.Link -> append(inlinePlainText(inline.label))
            MarkdownInline.LineBreak -> append(' ')
        }
    }
}

private fun isSameUrl(label: String, url: String): Boolean {
    val cleanLabel = label.removePrefix("https://").removePrefix("http://").removeSuffix("/")
    val cleanUrl = url.removePrefix("https://").removePrefix("http://").removeSuffix("/")
    return cleanLabel.equals(cleanUrl, ignoreCase = true)
}

private fun displayHostOf(url: String): String {
    if (url.lowercase().startsWith("mailto:")) {
        return url.substring(7).substringBefore('?').trim()
    }
    val host = runCatching { URI(url).host }.getOrNull() ?: return url
    return host.removePrefix("www.")
}

private fun shortUrlLabel(url: String, host: String): String {
    if (url.lowercase().startsWith("mailto:")) return host
    val uri = runCatching { URI(url) }.getOrNull() ?: return host
    val path = uri.rawPath.orEmpty().trimEnd('/')
    val query = uri.rawQuery?.let { "?$it" }.orEmpty()
    val suffix = path + query
    if (suffix.isEmpty()) return host
    val combined = host + suffix
    return if (combined.length <= 44) combined else combined.take(41) + "…"
}

private fun parseBlocks(lines: List<String>, depth: Int): List<MarkdownBlock> {
    val blocks = ArrayList<MarkdownBlock>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) {
            i++
            continue
        }

        val fence = fenceRegex.matchEntire(line)
        if (fence != null) {
            val marker = fence.groupValues[1]
            val markerChar = marker[0]
            val lang = fence.groupValues[2].trim().takeIf { it.isNotEmpty() }
            val codeLines = ArrayList<String>()
            i++
            while (i < lines.size) {
                val close = lines[i].trim()
                if (close.length >= marker.length && close.all { it == markerChar }) {
                    i++
                    break
                }
                codeLines += lines[i]
                i++
            }
            blocks += MarkdownBlock.CodeBlock(lang, codeLines.joinToString("\n"))
            continue
        }

        if (isDividerLine(line)) {
            blocks += MarkdownBlock.Divider
            i++
            continue
        }

        val heading = headingRegex.matchEntire(line.trimStart())
        if (heading != null) {
            val level = heading.groupValues[1].length
            val rawTitle = stripClosingHashes(heading.groupValues[2].trim())
            blocks += MarkdownBlock.Heading(level, parseInlines(rawTitle))
            i++
            continue
        }

        if (line.trimStart().startsWith(">")) {
            val quoteLines = ArrayList<String>()
            while (i < lines.size && lines[i].trimStart().startsWith(">")) {
                val trimmed = lines[i].trimStart().drop(1)
                quoteLines += if (trimmed.startsWith(" ")) trimmed.drop(1) else trimmed
                i++
            }
            if (depth < MAX_QUOTE_DEPTH) {
                blocks += MarkdownBlock.Quote(parseBlocks(quoteLines, depth + 1))
            } else {
                blocks += MarkdownBlock.Paragraph(parseInlines(quoteLines.joinToString("\n")))
            }
            continue
        }

        val bullet = bulletRegex.matchEntire(line)
        if (bullet != null) {
            val indent = computeIndent(bullet.groupValues[1])
            val body = bullet.groupValues[3]
            val (checked, itemText) = parseCheckboxPrefix(body)
            blocks += MarkdownBlock.BulletItem(indent, checked, parseInlines(itemText))
            i++
            continue
        }

        val ordered = orderedRegex.matchEntire(line)
        if (ordered != null) {
            val indent = computeIndent(ordered.groupValues[1])
            val number = ordered.groupValues[2].toIntOrNull() ?: 1
            blocks += MarkdownBlock.OrderedItem(indent, number, parseInlines(ordered.groupValues[3]))
            i++
            continue
        }

        val paraLines = ArrayList<String>()
        while (i < lines.size) {
            val next = lines[i]
            if (next.isBlank() || startsSpecialBlock(next)) break
            paraLines += next
            i++
        }
        if (paraLines.isNotEmpty()) {
            blocks += MarkdownBlock.Paragraph(parseInlines(paraLines.joinToString("\n")))
        } else {
            i++
        }
    }
    return blocks
}

private fun startsSpecialBlock(line: String): Boolean {
    if (fenceRegex.matches(line)) return true
    if (isDividerLine(line)) return true
    val trimmed = line.trimStart()
    if (headingRegex.matches(trimmed)) return true
    if (trimmed.startsWith(">")) return true
    if (bulletRegex.matches(line)) return true
    if (orderedRegex.matches(line)) return true
    return false
}

private fun isDividerLine(line: String): Boolean {
    val compact = line.trim().replace(" ", "").replace("\t", "")
    if (compact.length < 3) return false
    val first = compact[0]
    return (first == '-' || first == '*' || first == '_') && compact.all { it == first }
}

private fun stripClosingHashes(text: String): String {
    var end = text.length
    while (end > 0 && text[end - 1] == '#') end--
    return if (end < text.length && end > 0 && text[end - 1].isWhitespace()) {
        text.substring(0, end).trimEnd()
    } else {
        text
    }
}

private fun computeIndent(leading: String): Int {
    var spaces = 0
    for (ch in leading) spaces += if (ch == '\t') 2 else 1
    return (spaces / 2).coerceIn(0, 6)
}

private fun parseCheckboxPrefix(text: String): Pair<Boolean?, String> {
    if (text.length >= 4 && text[0] == '[' && text[2] == ']' && text[3] == ' ') {
        return when (text[1]) {
            ' ' -> false to text.substring(4)
            'x', 'X' -> true to text.substring(4)
            else -> null to text
        }
    }
    return null to text
}

private fun parseInlines(text: String, depth: Int = 0): List<MarkdownInline> {
    if (text.isEmpty()) return emptyList()
    if (depth >= MAX_INLINE_DEPTH) return listOf(MarkdownInline.Text(text))

    val result = ArrayList<MarkdownInline>()
    val buf = StringBuilder()

    fun flushText() {
        if (buf.isNotEmpty()) {
            val str = buf.toString()
            buf.clear()
            val prev = result.lastOrNull()
            if (prev is MarkdownInline.Text) {
                result[result.lastIndex] = MarkdownInline.Text(prev.text + str)
            } else {
                result += MarkdownInline.Text(str)
            }
        }
    }

    var i = 0
    while (i < text.length) {
        val ch = text[i]

        if (ch == '\n') {
            flushText()
            result += MarkdownInline.LineBreak
            i++
            continue
        }

        if (ch == '\\' && i + 1 < text.length && isEscapable(text[i + 1])) {
            buf.append(text[i + 1])
            i += 2
            continue
        }

        if (ch == '`') {
            val tickRun = countRun(text, i, '`')
            val closeIdx = findClosingBackticks(text, i + tickRun, tickRun)
            if (closeIdx >= 0) {
                flushText()
                var code = text.substring(i + tickRun, closeIdx)
                if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.any { it != ' ' }) {
                    code = code.substring(1, code.length - 1)
                }
                result += MarkdownInline.Code(code)
                i = closeIdx + tickRun
                continue
            }
        }

        if (ch == '[') {
            val parsed = tryParseMarkdownLink(text, i)
            if (parsed != null) {
                flushText()
                val labelInlines = parseInlines(parsed.label, depth + 1)
                if (isSafeUrl(parsed.url)) {
                    result += MarkdownInline.Link(labelInlines, parsed.url)
                } else {
                    for (node in labelInlines) {
                        if (node is MarkdownInline.Text && result.lastOrNull() is MarkdownInline.Text) {
                            val prev = result.last() as MarkdownInline.Text
                            result[result.lastIndex] = MarkdownInline.Text(prev.text + node.text)
                        } else {
                            result += node
                        }
                    }
                }
                i = parsed.nextIndex
                continue
            }
        }

        if ((ch == 'h' || ch == 'H' || ch == 'm' || ch == 'M' || ch == 'w' || ch == 'W') &&
            (i == 0 || !text[i - 1].isLetterOrDigit())
        ) {
            val match = bareUrlRegex.find(text.substring(i))
            if (match != null) {
                val trimmed = trimBareUrl(match.value)
                if (trimmed != null) {
                    val normalizedUrl = if (trimmed.lowercase().startsWith("www.")) "https://$trimmed" else trimmed
                    if (isSafeUrl(normalizedUrl)) {
                        flushText()
                        result += MarkdownInline.Link(listOf(MarkdownInline.Text(trimmed)), normalizedUrl)
                        i += trimmed.length
                        continue
                    }
                }
            }
        }

        if ((ch == '*' || ch == '_') && i + 2 < text.length && text[i + 1] == ch && text[i + 2] == ch) {
            val close = findClosingDelimiter(text, i + 3, ch, 3, wordBoundary = (ch == '_'), startIdx = i)
            if (close >= 0) {
                flushText()
                val inner = parseInlines(text.substring(i + 3, close), depth + 1)
                result += MarkdownInline.Bold(listOf(MarkdownInline.Italic(inner)))
                i = close + 3
                continue
            }
        }

        if ((ch == '*' || ch == '_') && i + 1 < text.length && text[i + 1] == ch) {
            val close = findClosingDelimiter(text, i + 2, ch, 2, wordBoundary = (ch == '_'), startIdx = i)
            if (close >= 0) {
                flushText()
                result += MarkdownInline.Bold(parseInlines(text.substring(i + 2, close), depth + 1))
                i = close + 2
                continue
            }
        }

        if (ch == '~' && i + 1 < text.length && text[i + 1] == '~') {
            val close = findClosingDelimiter(text, i + 2, '~', 2, wordBoundary = false, startIdx = i)
            if (close >= 0) {
                flushText()
                result += MarkdownInline.Strike(parseInlines(text.substring(i + 2, close), depth + 1))
                i = close + 2
                continue
            }
        }

        if (ch == '*' || ch == '_') {
            val close = findClosingDelimiter(text, i + 1, ch, 1, wordBoundary = (ch == '_'), startIdx = i)
            if (close >= 0) {
                flushText()
                result += MarkdownInline.Italic(parseInlines(text.substring(i + 1, close), depth + 1))
                i = close + 1
                continue
            }
        }

        buf.append(ch)
        i++
    }

    flushText()
    return result
}

private fun isEscapable(c: Char): Boolean = c in """\*_{}[]()#+-.!`~>|"""

private fun countRun(text: String, start: Int, ch: Char): Int {
    var k = start
    while (k < text.length && text[k] == ch) k++
    return k - start
}

private fun findClosingBackticks(text: String, from: Int, runLength: Int): Int {
    var i = from
    while (i < text.length) {
        if (text[i] == '`') {
            val len = countRun(text, i, '`')
            if (len == runLength) return i
            i += len
        } else {
            i++
        }
    }
    return -1
}

private class ParsedLink(val label: String, val url: String, val nextIndex: Int)

private fun tryParseMarkdownLink(text: String, openBracket: Int): ParsedLink? {
    var depth = 0
    var i = openBracket
    var closeBracket = -1
    while (i < text.length) {
        when (text[i]) {
            '\\' -> i += 2
            '`' -> {
                val len = countRun(text, i, '`')
                val end = findClosingBackticks(text, i + len, len)
                i = if (end >= 0) end + len else i + len
            }
            '\n' -> return null
            '[' -> {
                depth++
                i++
            }
            ']' -> {
                depth--
                if (depth == 0) {
                    closeBracket = i
                    break
                }
                i++
            }
            else -> i++
        }
    }
    if (closeBracket < 0 || closeBracket + 1 >= text.length || text[closeBracket + 1] != '(') return null

    var p = closeBracket + 2
    var parenDepth = 1
    while (p < text.length && parenDepth > 0) {
        val c = text[p]
        if (c == '\n') return null
        if (c == '\\' && p + 1 < text.length) {
            p += 2
            continue
        }
        when (c) {
            '(' -> parenDepth++
            ')' -> parenDepth--
        }
        if (parenDepth > 0) p++
    }
    if (parenDepth != 0) return null

    val label = text.substring(openBracket + 1, closeBracket)
    var dest = text.substring(closeBracket + 2, p).trim()
    if (dest.startsWith('<') && dest.contains('>')) {
        dest = dest.substring(1, dest.indexOf('>')).trim()
    } else {
        val spaceIdx = dest.indexOfFirst { it.isWhitespace() }
        if (spaceIdx > 0) dest = dest.substring(0, spaceIdx)
    }
    if (dest.isEmpty()) return null
    return ParsedLink(label = label, url = dest, nextIndex = p + 1)
}

private fun trimBareUrl(raw: String): String? {
    var end = raw.length
    while (end > 0) {
        val last = raw[end - 1]
        when {
            last in ".,;:!?\"'<>" -> end--
            last == ')' -> {
                val sub = raw.substring(0, end)
                if (sub.count { it == ')' } > sub.count { it == '(' }) end-- else break
            }
            last == ']' -> {
                val sub = raw.substring(0, end)
                if (sub.count { it == ']' } > sub.count { it == '[' }) end-- else break
            }
            last == '}' -> {
                val sub = raw.substring(0, end)
                if (sub.count { it == '}' } > sub.count { it == '{' }) end-- else break
            }
            else -> break
        }
    }
    return raw.substring(0, end).takeIf { it.isNotEmpty() }
}

private fun findClosingDelimiter(
    text: String,
    from: Int,
    ch: Char,
    count: Int,
    wordBoundary: Boolean,
    startIdx: Int,
): Int {
    if (wordBoundary && startIdx > 0 && text[startIdx - 1].isLetterOrDigit()) return -1
    if (from >= text.length || text[from].isWhitespace()) return -1

    var i = from
    var pendingStrong = 0
    while (i + count <= text.length) {
        val c = text[i]
        if (c == '\\') {
            i += 2
            continue
        }
        if (c == '`') {
            val len = countRun(text, i, '`')
            val end = findClosingBackticks(text, i + len, len)
            i = if (end >= 0) end + len else i + len
            continue
        }
        if (c == ch) {
            val run = countRun(text, i, ch)
            val opensHere = i == from || text[i - 1].isWhitespace()
            if (count == 1 && run >= 2 && opensHere) {
                // `**` after a space starts a nested strong span (`*a **b** c*`), so it can't close this one.
                pendingStrong++
                i += run
                continue
            }
            if (count == 1 && run >= 2 && pendingStrong > 0) {
                // This run first closes the nested strong span; a leftover single delimiter can still close ours.
                pendingStrong--
                val rest = run - 2
                if (rest == 1 && text[i - 1].let { !it.isWhitespace() }) {
                    val closeStart = i + 2
                    val afterClose = closeStart + 1
                    val boundaryOk = !wordBoundary || afterClose >= text.length || !text[afterClose].isLetterOrDigit()
                    if (boundaryOk) return closeStart
                }
                i += run
                continue
            }
            // A longer run can still close at its last `count` characters (`**bold *italic***`).
            if (run >= count && (run == count || count <= 2)) {
                val closeStart = i + run - count
                val beforeClose = closeStart - 1
                val afterClose = closeStart + count
                val boundaryOk = !wordBoundary || afterClose >= text.length || !text[afterClose].isLetterOrDigit()
                if (beforeClose >= from && !text[beforeClose].isWhitespace() && boundaryOk) {
                    return closeStart
                }
            }
            i += run
            continue
        }
        i++
    }
    return -1
}

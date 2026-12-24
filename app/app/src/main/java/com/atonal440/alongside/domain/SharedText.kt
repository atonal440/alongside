package com.atonal440.alongside.domain

import com.atonal440.alongside.data.TaskLimits

private val LINK = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)
private val QUOTES = charArrayOf('"', '“', '”')

/** Keeps a title short enough to read in a list; what is cut stays in the notes. */
private const val TITLE_LENGTH = 120
private const val LINK_KEPT_MAX = 2_000

/**
 * The new task that text shared from another app starts as. Browsers send a page's name as [subject] and its address as
 * [text]; other apps send only [text], often a sentence with a link in it. The title is the best single line, and the notes
 * keep whatever the title does not say, links always. Dates are not read: a headline's "Friday" is rarely when to do it.
 */
fun sharedDraft(text: String?, subject: String?): QuickAddDraft {
    val body = text.orEmpty().replace("\r\n", "\n").trim()
    val name = subject.orEmpty().oneLine()
    val lines = body.lineSequence().map { it.replace(LINK, " ").oneLine().trim(*QUOTES).trimEnd(':', '-', '–', '—', '|', ' ') }
        .filter { it.isNotEmpty() }
    // "---" is a last resort; an emoji is not a letter but still says something.
    val firstWords = lines.firstOrNull { line -> line.any(Char::isLetterOrDigit) } ?: lines.firstOrNull()
    val fullTitle = name.ifEmpty { null } ?: firstWords ?: LINK.find(body)?.value?.let(::linkName).orEmpty()
    val title = fullTitle.shortened(TITLE_LENGTH)
    val saidByTitle = body == title || body.trim(*QUOTES) == title
    // A title that was cut and is not in the body would otherwise lose its end.
    val notes = listOfNotNull(fullTitle.takeIf { it != title && it !in body.oneLine() }, body.takeUnless { saidByTitle || it.isEmpty() })
        .joinToString("\n\n")
    val kept = notes.fittingNotes()
    return QuickAddDraft(title = title, notes = kept, sharedNotes = kept)
}

/** Cuts to what a task's notes can hold. Browsers put the page's address after the selected text, where cutting from the end would lose it. */
internal fun String.fittingNotes(): String {
    val short = shortened(TaskLimits.NOTES_MAX)
    val link = LINK.findAll(this).lastOrNull()?.value?.takeIf { it !in short && it.length <= LINK_KEPT_MAX } ?: return short
    return shortened(TaskLimits.NOTES_MAX - link.length - 2) + "\n\n" + link
}

/** "example.com/recipes/soup" for a link with nothing else to call it. */
private fun linkName(url: String): String =
    url.substringAfter("://").substringBefore('?').substringBefore('#').removePrefix("www.").trimEnd('/')

private fun String.oneLine() = replace(Regex("""\s+"""), " ").trim()

/** Cuts at a word where it can, never through a surrogate pair. */
private fun String.shortened(max: Int): String {
    if (length <= max) return this
    val cut = take(max - 1).let { if (it.last().isHighSurrogate()) it.dropLast(1) else it }
    val space = cut.indexOfLast(Char::isWhitespace)
    return (if (space > max * 0.6) cut.take(space) else cut).trimEnd() + "…"
}

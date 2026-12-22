package com.atonal440.alongside.domain

import java.text.Normalizer
import kotlin.math.floor

/**
 * The typed marks in quick-add text: `#project`, `@tag`, `!high` and `~30m`. A port of `shared/quickadd/marks.ts`, which
 * documents the grammar; `shared/quickadd/quickadd-mark-cases.json` is the spec both run. It runs before [QuickAddParser],
 * which then reads the dates in [Marks.rest].
 */
object QuickAddMarks {
    data class Name(val id: String, val title: String)

    data class Marks(
        val projectId: String? = null,
        /** Existing tags, in the order typed. */
        val tagIds: List<String> = emptyList(),
        /** Titles of tags that do not exist yet, as typed. */
        val newTags: List<String> = emptyList(),
        /** `low`, `normal`, `high` or `urgent`. */
        val priority: String? = null,
        val estimateMinutes: Int? = null,
        /** The text without the marks that were understood. */
        val rest: String,
    )

    const val TAG_TITLE_MAX = 50
    const val TASK_TAGS_MAX = 20
    const val ESTIMATE_MAX_MINUTES = 60_000

    private val newTagName = Regex("""^\p{L}[\p{L}\p{M}\p{N}]*(?:[-_][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*""")
    private val priorityMark = Regex("""^!(?:(low|normal|high|urgent)|(!{1,2})(?=\s|$))""", RegexOption.IGNORE_CASE)
    private val estimateMark = Regex(
        """^~(?:(\d{1,4}(?:\.\d{1,2})?)\s?h(?:ours?|rs?)?(?:\s?(\d{1,2})\s?m(?:in(?:ute)?s?)?)?|(\d{1,5})\s?m(?:in(?:ute)?s?)?)(?![^\s\p{L}\p{N}]*[\p{L}\p{M}\p{N}])""",
        RegexOption.IGNORE_CASE,
    )

    /** The word goes on, directly or after punctuation: `home` does not end inside `homework`, `home-office` or `home's`. */
    private val wordGoesOn = Regex("""^[^\s\p{L}\p{N}]*[\p{L}\p{M}\p{N}]""")
    private val whitespace = Regex("""\s+""")
    private val spaceBeforePunct = Regex("""\s+([,.;:!?])(?=\s|$)""")
    private val edges = Regex("""^[\s,;:]+|[\s,;:]+$""")

    fun read(typed: String, projects: List<Name>, tags: List<Name>): Marks {
        val text = nfc(typed)
        var projectId: String? = null
        val tagIds = ArrayList<String>()
        val newTags = ArrayList<String>()
        var priority: String? = null
        var estimate: Int? = null

        /** Length of the mark understood at [at], or 0. */
        fun take(at: Int): Int {
            val tail = text.substring(at)
            when (tail[0]) {
                '#' -> {
                    val project = (if (projectId == null) knownName(text, at + 1, projects) else null) ?: return 0
                    projectId = project.first
                    return project.second + 1
                }
                '@' -> {
                    val room = tagIds.size + newTags.size < TASK_TAGS_MAX
                    val tag = knownName(text, at + 1, tags)
                    if (tag != null) {
                        if (tag.first !in tagIds) {
                            if (!room) return 0
                            tagIds += tag.first
                        }
                        return tag.second + 1
                    }
                    val name = newTagName.find(tail.substring(1))?.value ?: return 0
                    if (name.length > TAG_TITLE_MAX || goesOn(tail, 1 + name.length)) return 0
                    if (newTags.none { it.lowercase() == name.lowercase() }) {
                        if (!room) return 0
                        newTags += name
                    }
                    return name.length + 1
                }
                '!' -> {
                    val mark = (if (priority == null) priorityMark.find(tail) else null) ?: return 0
                    if (goesOn(tail, mark.value.length)) return 0
                    priority = mark.groups[1]?.value?.lowercase() ?: if (mark.groupValues[2] == "!") "high" else "urgent"
                    return mark.value.length
                }
                '~' -> {
                    val mark = (if (estimate == null) estimateMark.find(tail) else null) ?: return 0
                    val minutes = mark.groups[3]?.value?.toInt()
                        ?: (floor(mark.groupValues[1].toDouble() * 60 + 0.5).toInt() + (mark.groups[2]?.value?.toInt() ?: 0))
                    if (minutes !in 1..ESTIMATE_MAX_MINUTES) return 0
                    estimate = minutes
                    return mark.value.length
                }
                else -> return 0
            }
        }

        val left = StringBuilder()
        var at = 0
        while (at < text.length) {
            val length = if (at == 0 || text[at - 1].isWhitespace()) take(at) else 0
            if (length == 0) left.append(text[at++]) else at += length
        }
        val rest = left.toString()
        return Marks(
            projectId, tagIds, newTags, priority, estimate,
            if (rest == text) typed else rest.replace(spaceBeforePunct, "$1").replace(whitespace, " ").replace(edges, ""),
        )
    }

    private fun nfc(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFC)

    private fun goesOn(text: String, at: Int): Boolean = wordGoesOn.containsMatchIn(text.substring(at))

    /** The longest known title typed at [at], in any of its spellings: its id and length. Of equally long ones, the title typed as it is written. */
    private fun knownName(text: String, at: Int, names: List<Name>): Pair<String, Int>? {
        var best: Pair<String, Int>? = null
        var bestAsWritten = false
        for (name in names) {
            val words = nfc(name.title).trim().split(whitespace)
            for (separator in listOf(" ", "-", "_", "")) {
                val spelling = words.joinToString(separator)
                val asWritten = separator == " "
                val length = best?.second ?: 0
                if (spelling.length < length || (spelling.length == length && (bestAsWritten || !asWritten)) || spelling.isEmpty()) continue
                if (text.startsWith(spelling, at, ignoreCase = true) && !goesOn(text, at + spelling.length)) {
                    best = name.id to spelling.length
                    bestAsWritten = asWritten
                }
            }
        }
        return best
    }
}

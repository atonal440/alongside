package com.atonal440.alongside.domain

import com.atonal440.alongside.data.Tag
import java.text.Normalizer

/** Tag names are compared without regard to case, surrounding space or how an accent is encoded (`shared/tags.ts`). */
fun tagTitleKey(title: String): String = Normalizer.normalize(title, Normalizer.Form.NFC).trim().lowercase()

/** Positioned tags first, then by name. */
val tagOrder: Comparator<Tag> = compareBy<Tag, Double?>(nullsLast()) { it.position }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.title }.thenBy { it.id }

/** A tag name as typed in a form, where a leading `@` is allowed but not part of it. */
fun typedTagTitle(typed: String): String = typed.trim().removePrefix("@").trim()

/** Why [title] can't be a tag's name (`TagTitleSchema` in shared/wire/tagCommands.ts), or null. */
fun tagTitleProblem(title: String): String? = when {
    title.isBlank() -> "A tag needs a name."
    title.length > QuickAddMarks.TAG_TITLE_MAX -> "Tag names can be up to ${QuickAddMarks.TAG_TITLE_MAX} characters."
    title.startsWith('@') || title.startsWith('#') -> "A tag name can’t start with @ or #."
    title.any { it == '\n' || it == '\r' || it == '\t' } -> "A tag name is a single line."
    else -> null
}

/** As [tagTitleProblem], and also when another tag than [except] has the name. */
fun tagTitleProblem(title: String, tags: List<Tag>, except: String? = null): String? =
    tagTitleProblem(title) ?: tags.find { it.id != except && tagTitleKey(it.title) == tagTitleKey(title) }?.let { "There is already a tag named ${it.title}." }

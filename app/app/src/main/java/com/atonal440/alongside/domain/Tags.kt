package com.atonal440.alongside.domain

import com.atonal440.alongside.data.Tag
import java.text.Normalizer

/** Tag names are compared without regard to case, surrounding space or how an accent is encoded (`shared/tags.ts`). */
fun tagTitleKey(title: String): String = Normalizer.normalize(title, Normalizer.Form.NFC).trim().lowercase()

/** Positioned tags first, then by name. */
val tagOrder: Comparator<Tag> = compareBy<Tag, Double?>(nullsLast()) { it.position }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.title }.thenBy { it.id }

package com.atonal440.alongside.domain

import kotlinx.datetime.LocalDateTime

/**
 * The entry point the PWA (or the Worker) calls: `parseQuickAdd("call mom tomorrow at 5pm", "2026-10-25T10:58")`.
 * It takes the caller's wall clock as an ISO local date-time and returns the parse as a JSON string, so there is
 * no Kotlin object to marshal across the boundary.
 */
@OptIn(ExperimentalJsExport::class)
@JsExport
fun parseQuickAdd(text: String, now: String): String {
    val p = QuickAddParser.parse(text, LocalDateTime.parse(now))
    fun q(s: String?): String = if (s == null) "null" else buildString {
        append('"')
        for (ch in s) when {
            ch == '"' -> append("\\\"")
            ch == '\\' -> append("\\\\")
            ch.code < 0x20 -> append("\\u").append(ch.code.toString(16).padStart(4, '0'))
            else -> append(ch)
        }
        append('"')
    }
    val spans = p.spans.joinToString(",", "[", "]") { """{"kind":${q(it.kind)},"text":${q(it.text)}}""" }
    return """{"date":${q(p.date?.toString())},"time":${q(p.time?.toString())},"recurrence":${q(p.recurrence)},"approx":${p.approx},"rest":${q(p.rest)},"spans":$spans}"""
}

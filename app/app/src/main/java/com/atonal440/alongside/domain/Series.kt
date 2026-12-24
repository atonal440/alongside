package com.atonal440.alongside.domain

import com.atonal440.alongside.data.Duty
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset

/**
 * When a series next happens, as the Routines list and the series sheet say it: "Tomorrow", or "Thu 5 at 9 am" when it has a
 * clock time. An all-day series (no zone, anchored at noon UTC) names its UTC date. Null once it has ended or has
 * nothing left.
 */
fun nextOccurrenceLabel(duty: Duty, zone: ZoneId = Clock.zone): String? {
    if (duty.isEnded) return null
    return duty.next_occurrence_at?.let { occurrenceLabel(it, duty, zone) }
}

/** One occurrence of a series, said the same way. */
fun occurrenceLabel(occurrence: String, duty: Duty, zone: ZoneId = Clock.zone): String {
    val at = parseInstant(occurrence) ?: return occurrence
    // Decided for each one: a series with no zone that repeats within a day has both kinds.
    if (duty.timezone == null && at.atOffset(ZoneOffset.UTC).toLocalTime() == LocalTime.NOON) return friendlyDay(at.atOffset(ZoneOffset.UTC).toLocalDate(), withDayNumber = true)
    return "${friendlyDay(at.atZone(zone).toLocalDate(), withDayNumber = true)} at ${friendlyTime(at, zone)}"
}

/** The instant that skips just the next occurrence: occurrences are whole minutes, so it is the minute after. */
fun justAfterNext(duty: Duty): String? = parseInstant(duty.next_occurrence_at)?.plusSeconds(60)?.toWire()

/** The instant that skips every occurrence before [day], or null when the next one is not before it. */
fun skipUntil(duty: Duty, day: LocalDate, zone: ZoneId = Clock.zone): String? {
    val next = parseInstant(duty.next_occurrence_at) ?: return null
    val start = if (duty.isAllDay) day.atStartOfDay(ZoneOffset.UTC).toInstant() else day.atStartOfDay(zone).toInstant()
    return start.takeIf { it > next }?.toWire()
}

/** What stands in for the next date after a skip, until the server has worked it out. */
const val NEXT_UNKNOWN = "Next date shows after a sync"

/** Shown instead of a next date for a series that an archived project hides. */
const val STOPPED_LABEL = "Stopped by an archived project"

/** The series the Routines tab lists: not ended, soonest first (paused ones last). */
fun liveSeries(duties: List<Duty>): List<Duty> =
    duties.filter { !it.isEnded }.sortedWith(compareBy<Duty> { it.isPaused }.thenBy { parseInstant(it.next_occurrence_at) ?: java.time.Instant.MAX })

package com.atonal440.alongside.domain

import androidx.compose.runtime.Immutable
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * Google Calendar as the worker sends it (`GET /api/v2/calendar`, `shared/calendar.ts`). The connection and the choice of
 * calendars are made in the web app; the phone only shows the events. They are not tasks and never enter the task sync.
 */
@Serializable
@Immutable
data class CalendarView(
    val state: CalendarState,
    val calendars: List<CalendarSource> = emptyList(),
    val events: List<CalendarEvent> = emptyList(),
)

@Serializable
enum class CalendarState {
    @SerialName("not_set_up") NotSetUp,
    @SerialName("not_connected") NotConnected,
    @SerialName("connected") Connected,
    /** The sign-in no longer works, and the events are the last ones seen. */
    @SerialName("reconnect") Reconnect,
}

@Serializable
@Immutable
data class CalendarSource(val id: String, val name: String, val color: String? = null)

/** [start] and [end] are instants, or, when [allDay], dates with [end] the day after the last. */
@Serializable
@Immutable
data class CalendarEvent(
    val id: String,
    val title: String,
    val allDay: Boolean,
    val start: String,
    val end: String,
    val calendarId: String,
    val location: String? = null,
    val url: String? = null,
    /** Not a firm yes. */
    val tentative: Boolean = false,
)

/** An event as today's list shows it. */
@Immutable
data class TodayEvent(
    val event: CalendarEvent,
    val calendar: CalendarSource?,
    /** "All day", "2 pm to 3:30 pm", "until 6 am" for one that began before today, or "from 9 am" for one that ends after it. */
    val time: String,
    val isNow: Boolean,
)

/** What is left of today's events at [now]: those that last all day, then the rest by when they start. */
fun CalendarView.leftToday(now: Instant, zone: ZoneId = Clock.zone): List<TodayEvent> {
    val today = now.atZone(zone).toLocalDate()
    val dayStart = today.atStartOfDay(zone).toInstant()
    val dayEnd = today.plusDays(1).atStartOfDay(zone).toInstant()
    val sources = calendars.associateBy { it.id }
    return events.mapNotNull { event ->
        val (start, end) = event.span(zone) ?: return@mapNotNull null
        // One without a length counts until its minute is over.
        val over = maxOf(end, start.plusSeconds(60))
        if (start >= dayEnd || over <= dayStart || over <= now) return@mapNotNull null
        val fillsDay = start <= dayStart && end >= dayEnd
        val time = when {
            fillsDay -> "All day"
            start < dayStart -> "until ${friendlyTime(end, zone)}"
            // It ends on another day, so its end time alone would read as today's.
            end > dayEnd -> "from ${friendlyTime(start, zone)}"
            end <= start -> friendlyTime(start, zone)
            else -> "${friendlyTime(start, zone)} to ${friendlyTime(end, zone)}"
        }
        Triple(TodayEvent(event, sources[event.calendarId], time, isNow = !fillsDay && start <= now), !fillsDay, start)
    }.sortedWith(compareBy({ it.second }, { it.third }, { it.first.event.title })).map { it.first }
}

/** Null when the worker sent times this app can't read. */
private fun CalendarEvent.span(zone: ZoneId): Pair<Instant, Instant>? = runCatching {
    if (!allDay) return@runCatching Instant.parse(start) to Instant.parse(end)
    val first = LocalDate.parse(start)
    // Google takes an all-day event whose end is its start as one day.
    val after = maxOf(LocalDate.parse(end), first.plusDays(1))
    first.atStartOfDay(zone).toInstant() to after.atStartOfDay(zone).toInstant()
}.getOrNull()

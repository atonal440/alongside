package com.atonal440.alongside

import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.CalendarCache
import com.atonal440.alongside.domain.CalendarEvent
import com.atonal440.alongside.domain.CalendarState
import com.atonal440.alongside.domain.CalendarView
import com.atonal440.alongside.domain.leftToday
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.ZoneId

class CalendarTest {
    @get:Rule val folder = TemporaryFolder()
    private val chicago = ZoneId.of("America/Chicago")

    private fun timed(id: String, start: String, end: String) = CalendarEvent(id, id, allDay = false, start, end, "c")
    private fun allDay(id: String, start: String, end: String) = CalendarEvent(id, id, allDay = true, start, end, "c")
    private fun left(now: String, vararg events: CalendarEvent) =
        CalendarView(CalendarState.Connected, events = events.toList()).leftToday(Instant.parse(now), chicago)

    @Test
    fun `lists what is left today, all-day events first, and drops what is over`() {
        val events = arrayOf(
            timed("dinner", "2026-12-23T01:00:00Z", "2026-12-23T02:30:00Z"),
            timed("standup", "2026-12-22T15:00:00Z", "2026-12-22T15:15:00Z"),
            timed("review", "2026-12-22T16:00:00Z", "2026-12-22T17:00:00Z"),
            timed("tomorrow", "2026-12-23T15:00:00Z", "2026-12-23T16:00:00Z"),
            allDay("trip", "2026-12-21", "2026-12-23"),
            allDay("yesterday", "2026-12-21", "2026-12-22"),
        )
        // 10:30 in Chicago. The evening event is already on the 23rd in UTC.
        val found = left("2026-12-22T16:30:00Z", *events)
        assertEquals(listOf("trip", "review", "dinner"), found.map { it.event.id })
        assertEquals(listOf("All day", "10 am to 11 am", "7 pm to 8:30 pm"), found.map { it.time })
        assertEquals(listOf(false, true, false), found.map { it.isNow })
    }

    @Test
    fun `one that crosses midnight says when it ends, and unreadable times are left out`() {
        val night = timed("night", "2026-12-22T04:00:00Z", "2026-12-22T12:00:00Z")
        assertEquals(listOf("until 6 am"), left("2026-12-22T11:00:00Z", night, timed("bad", "soon", "later")).map { it.time })
        assertEquals(emptyList<Any>(), left("2026-12-22T12:00:00Z", night))
        // 9 am today to 5 pm in two days.
        assertEquals(listOf("from 9 am"), left("2026-12-22T11:00:00Z", timed("conference", "2026-12-22T15:00:00Z", "2026-12-24T23:00:00Z")).map { it.time })
        // Midnight ends the day before.
        assertEquals(emptyList<Any>(), left("2026-12-22T06:00:00Z", timed("evening", "2026-12-22T01:00:00Z", "2026-12-22T06:00:00Z")))
    }

    // As the worker sends it, with fields this app does not use.
    private fun reply(title: String): JsonObject = AlongsideApi.parse(
        """{"state":"connected","redirectUri":"https://x/google/callback","refreshedAt":null,"problem":null,"assistants":false,
           "calendars":[{"id":"c","name":"Home","color":"#336699","primary":true,"selected":true}],
           "events":[{"id":"e","uid":"u","title":"$title","location":null,"url":null,"kind":"event","busy":true,"tentative":false,
                      "allDay":false,"start":"2026-12-22T16:00:00Z","end":"2026-12-22T17:00:00Z","calendarId":"c"}]}""",
    )
    private fun CalendarCache.titles() = view.value?.events?.map { it.title }

    @Test
    fun `the last copy shows at once and offline`() = runBlocking {
        val file = File(folder.root, "calendar.json")
        CalendarCache(file).run { load("a"); refresh("a") { reply("Dentist") } }
        val next = CalendarCache(file)
        next.load("a")
        assertEquals(listOf("Dentist"), next.titles())
        next.refresh("a") { throw IOException("offline") }
        next.refresh("a") { AlongsideApi.parse("""{"state":"from the future"}""") }
        assertEquals(listOf("Dentist"), next.titles())
    }

    @Test
    fun `a slow answer does not undo a newer one`() = runBlocking {
        val cache = CalendarCache(File(folder.root, "calendar.json"))
        cache.load("a")
        cache.refresh("a") { cache.refresh("a") { reply("New") }; reply("Old") }
        assertEquals(listOf("New"), cache.titles())
    }

    @Test
    fun `another server never shows or keeps the events of the first`() = runBlocking {
        val file = File(folder.root, "calendar.json")
        val cache = CalendarCache(file)
        cache.load("a")
        cache.refresh("a") { reply("Dentist") }
        // The switch happens while the first server is still answering.
        cache.refresh("a") { cache.reset("b"); reply("Late") }
        assertNull(cache.view.value)
        assertEquals(false, file.exists())
        // A caller that read the settings before the switch.
        cache.load("a", CalendarView(CalendarState.Connected))
        assertNull(cache.view.value)
        file.writeText("not json")
        assertNull(CalendarCache(file).apply { load("b") }.view.value)
    }
}

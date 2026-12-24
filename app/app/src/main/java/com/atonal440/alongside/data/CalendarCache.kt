package com.atonal440.alongside.data

import com.atonal440.alongside.domain.CalendarView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import java.io.File
import java.util.concurrent.atomic.AtomicLong

/**
 * The last calendar the worker sent, kept in [file] so today's events show at once and offline. The file belongs in the
 * cache folder, which is never backed up.
 */
class CalendarCache(private val file: File) {
    @Serializable
    private data class Stored(val source: String, val view: CalendarView)

    private val turn = Mutex()
    private var source: String? = null
    private val tickets = AtomicLong()
    private var shown = 0L
    private val _view = MutableStateFlow<CalendarView?>(null)
    val view: StateFlow<CalendarView?> = _view.asStateFlow()

    /** The first time, shows the copy kept for [source], or [sample] for sample data. Only [reset] changes the source after that. */
    suspend fun load(source: String, sample: CalendarView? = null) = turn.withLock { if (this.source == null) open(source, sample) }

    /** Moves to [source] and forgets the events of the one before, on screen and on disk. */
    suspend fun reset(source: String, sample: CalendarView? = null) = turn.withLock {
        this.source = null
        _view.value = null
        withContext(Dispatchers.IO) { file.delete() }
        open(source, sample)
    }

    /** Replaces the copy with what [fetch] returns. It stays as it was when that fails: offline, or a worker from before there was a calendar. */
    suspend fun refresh(source: String, fetch: suspend () -> JsonObject) {
        val ticket = tickets.incrementAndGet()
        val view = try {
            AlongsideApi.json.decodeFromJsonElement(CalendarView.serializer(), fetch())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return
        }
        turn.withLock {
            // The person may have switched servers while it was read.
            if (this.source != source) return@withLock
            // A slow answer must not undo a newer one.
            if (ticket < shown) return@withLock
            shown = ticket
            _view.value = view
            withContext(Dispatchers.IO) {
                runCatching { file.writeText(AlongsideApi.json.encodeToString(Stored.serializer(), Stored(source, view))) }
            }
        }
    }

    private suspend fun open(source: String, sample: CalendarView?) {
        val view = sample ?: withContext(Dispatchers.IO) {
            runCatching { AlongsideApi.json.decodeFromString(Stored.serializer(), file.readText()) }.getOrNull()
        }?.takeIf { it.source == source }?.view
        // Together and last, so a caller cancelled while the file was read leaves it to the next one.
        this.source = source
        _view.value = view
    }
}

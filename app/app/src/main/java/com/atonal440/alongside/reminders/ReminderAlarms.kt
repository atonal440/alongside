package com.atonal440.alongside.reminders

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.Settings
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import java.time.Instant

/**
 * One firing the phone should alarm for. The worker resolves it (anchor dates, offsets, snoozes),
 * so the app keeps no second copy of the reminder resolver (docs/worker/reminders.md, stage 4).
 */
@Serializable
data class UpcomingReminder(
    val reminderId: String,
    val taskId: String? = null,
    val title: String,
    val body: String? = null,
    val fireAt: String,
    val dueAt: String,
    val expiresAt: String,
) {
    /** One alarm and one notification per reminder: a newer firing replaces the older one. */
    val requestCode: Int get() = reminderId.hashCode()

    /** One firing: the phone rings for it once, then waits for the next due time. */
    val key: String get() = "$reminderId@$dueAt"
}

/**
 * Native reminder alarms. After each sync the app asks the worker for the firings due in the
 * next week ([HORIZON_HOURS]), keeps the list, and sets one exact alarm per reminder with
 * [AlarmManager.setExactAndAllowWhileIdle]. Alarms survive the app being closed and the phone
 * being offline; they are set again from the kept list after a reboot or a clock change. A firing
 * the worker no longer lists (acknowledged, moved, cancelled) loses its alarm at the next sync.
 * A firing already due but not yet expired still rings (a late alarm, a reboot past its time), once.
 */
object ReminderAlarms {
    private const val PREFS = "alongside_reminders"
    private const val KEY_UPCOMING = "upcoming"
    private const val KEY_HAS_UPCOMING = "has_upcoming"
    private const val KEY_SCHEDULED = "scheduled_codes"
    private const val KEY_SHOWN = "shown_firings"
    const val HORIZON_HOURS = 168
    private const val REFRESH_REQUEST_CODE = 0x52454d
    /** A refresh from a broadcast must finish well inside the system's limit for receivers. */
    private const val FETCH_TIMEOUT_SECONDS = 8L

    private val listSerializer = ListSerializer(UpcomingReminder.serializer())

    /**
     * One change to the kept list at a time. Fetches run outside the lock (so a receiver never
     * waits on another's network call) and are numbered; a reply is kept only if nothing that
     * started later (another fetch, a snooze) has been applied first, so a slow, older reply can't
     * overwrite a newer list.
     */
    private val lock = Mutex()
    private val generation = AtomicLong(0)
    private var applied = 0L

    /** Fetch the upcoming firings and set alarms for them. Quietly keeps the old list when offline. */
    suspend fun refresh(context: Context, settings: Settings): Unit = withContext(Dispatchers.IO) {
        if (!settings.isConnected || settings.sampleMode) {
            clear(context)
            return@withContext
        }
        val ticket = generation.incrementAndGet()
        val items = runCatching {
            val reply = AlongsideApi(settings.serverUrl, settings.token).upcomingReminders(HORIZON_HOURS, FETCH_TIMEOUT_SECONDS)
            val array = reply["items"] as? JsonArray ?: return@withContext
            AlongsideApi.json.decodeFromJsonElement(listSerializer, array)
        }.getOrNull() ?: return@withContext
        lock.withLock {
            if (ticket < applied) return@withContext
            // The user switched server or signed out while this was in flight: the list isn't theirs.
            if (!sameSource(settings, Settings.load(context))) return@withContext
            applied = ticket
            save(context, items)
            schedule(context)
        }
    }

    /** After a Snooze: set the alarm for the snoozed firing the worker answered with, without another fetch. */
    suspend fun applySnooze(context: Context, settings: Settings, next: UpcomingReminder): Unit = withContext(Dispatchers.IO) {
        val ticket = generation.incrementAndGet()
        lock.withLock {
            if (!sameSource(settings, Settings.load(context))) return@withContext
            applied = ticket
            val items = load(context).filter { it.reminderId != next.reminderId } + next
            save(context, items.sortedBy { it.dueAt })
            schedule(context)
        }
    }

    /** After a Done: drop the firing and forget that it rang, so it rings again if the reminder is armed again for the same time. */
    suspend fun applyDone(context: Context, settings: Settings, item: UpcomingReminder): Unit = withContext(Dispatchers.IO) {
        val ticket = generation.incrementAndGet()
        lock.withLock {
            if (!sameSource(settings, Settings.load(context))) return@withContext
            applied = ticket
            save(context, load(context).filter { it.key != item.key })
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putStringSet(KEY_SHOWN, shownEntries(context).filter { it.substringBefore(' ') != item.key }.toSet())
                .apply()
            schedule(context)
        }
    }

    /** Set the alarms again from the kept list (after a reboot, an app update or a clock change). */
    suspend fun reschedule(context: Context): Unit = withContext(Dispatchers.IO) {
        lock.withLock { schedule(context) }
    }

    /** The alarm for this firing went off. True the first time only, so a firing rings once. */
    suspend fun claimShown(context: Context, item: UpcomingReminder): Boolean = withContext(Dispatchers.IO) {
        lock.withLock {
            if (item.key in shownKeys(context)) return@withLock false
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putStringSet(KEY_SHOWN, shownEntries(context) + "${item.key} ${item.expiresAt}")
                .apply()
            true
        }
    }

    /** Whether any reminder is waiting to fire on this phone (the app asks for notification permission then). */
    fun hasUpcoming(context: Context): Boolean {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.contains(KEY_HAS_UPCOMING)) return prefs.getBoolean(KEY_HAS_UPCOMING, false)
        return load(context).isNotEmpty()
    }

    /** Cancel every alarm and forget the list (disconnected, sample mode or signed out). */
    suspend fun clear(context: Context): Unit = withContext(Dispatchers.IO) {
        val ticket = generation.incrementAndGet()
        lock.withLock {
            applied = ticket
            clearLocked(context)
        }
    }

    private fun sameSource(a: Settings, b: Settings): Boolean =
        a.sampleMode == b.sampleMode && a.serverUrl.trim() == b.serverUrl.trim() && a.token.trim() == b.token.trim()

    /**
     * Set alarms for the kept list, and cancel the ones for firings no longer in it. A firing already
     * due but not yet expired rings right away, unless its alarm already went off.
     */
    private fun schedule(context: Context) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        val settings = Settings.load(context)
        if (!settings.isConnected || settings.sampleMode) {
            clearLocked(context)
            return
        }
        val now = Instant.now()
        val shown = shownKeys(context)
        val ringing = load(context).filter { item ->
            item.key !in shown && runCatching {
                Instant.parse(item.dueAt)
                now.isBefore(Instant.parse(item.expiresAt))
            }.getOrDefault(false)
        }
        val wanted = ringing.map { it.requestCode }.toSet()
        for (code in scheduledCodes(context) - wanted) {
            alarms.cancel(firePendingIntent(context, code, null))
        }
        for (item in ringing) {
            val at = maxOf(Instant.parse(item.dueAt).toEpochMilli(), now.toEpochMilli())
            val pending = firePendingIntent(context, item.requestCode, item)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()) {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
            } else {
                // Without the exact-alarm grant the system may deliver it some minutes late.
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
            }
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putStringSet(KEY_SCHEDULED, wanted.map(Int::toString).toSet())
            .apply()
        // Reminders made elsewhere (MCP, the PWA) reach the phone at its next sync. While the app is
        // closed, an inexact half-hourly wake-up refreshes the list; the system may stretch it in Doze.
        alarms.setInexactRepeating(
            AlarmManager.ELAPSED_REALTIME,
            android.os.SystemClock.elapsedRealtime() + AlarmManager.INTERVAL_HALF_HOUR,
            AlarmManager.INTERVAL_HALF_HOUR,
            refreshPendingIntent(context),
        )
    }

    private fun refreshPendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, ReminderRefreshReceiver::class.java).setAction(ReminderRefreshReceiver.ACTION_REFRESH)
        return PendingIntent.getBroadcast(context, REFRESH_REQUEST_CODE, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun clearLocked(context: Context) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        for (code in scheduledCodes(context)) alarms?.cancel(firePendingIntent(context, code, null))
        alarms?.cancel(refreshPendingIntent(context))
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }

    private fun firePendingIntent(context: Context, requestCode: Int, item: UpcomingReminder?): PendingIntent {
        val intent = Intent(context, ReminderAlarmReceiver::class.java).setAction(ReminderAlarmReceiver.ACTION_FIRE)
        if (item != null) ReminderNotifications.putReminder(intent, item)
        return PendingIntent.getBroadcast(context, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun scheduledCodes(context: Context): Set<Int> =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getStringSet(KEY_SCHEDULED, emptySet())
            .orEmpty().mapNotNull(String::toIntOrNull).toSet()

    /** Rung firings as "key expiresAt" (older versions of the app kept only the key). */
    private fun shownEntries(context: Context): Set<String> =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getStringSet(KEY_SHOWN, emptySet()).orEmpty().toSet()

    private fun shownKeys(context: Context): Set<String> = shownEntries(context).map { it.substringBefore(' ') }.toSet()

    /**
     * Keep the list, and forget rung firings once they are neither listed nor able to come back. A firing
     * leaves the list when its task is finished and returns when that is undone; it must not ring again then.
     */
    private fun save(context: Context, items: List<UpcomingReminder>) {
        val keys = items.map { it.key }.toSet()
        val now = Instant.now()
        val shown = shownEntries(context).filter { entry ->
            entry.substringBefore(' ') in keys ||
                runCatching { now.isBefore(Instant.parse(entry.substringAfter(' ', ""))) }.getOrDefault(false)
        }.toSet()
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_UPCOMING, AlongsideApi.json.encodeToString(listSerializer, items))
            .putBoolean(KEY_HAS_UPCOMING, items.isNotEmpty())
            .putStringSet(KEY_SHOWN, shown)
            .apply()
    }

    private fun load(context: Context): List<UpcomingReminder> {
        val text = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_UPCOMING, null) ?: return emptyList()
        return runCatching { AlongsideApi.json.decodeFromString(listSerializer, text) }.getOrDefault(emptyList())
    }
}

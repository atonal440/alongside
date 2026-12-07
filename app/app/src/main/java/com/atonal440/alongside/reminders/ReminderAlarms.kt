package com.atonal440.alongside.reminders

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.Settings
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
}

/**
 * Native reminder alarms. After each sync the app asks the worker for the firings due in the
 * next week ([HORIZON_HOURS]), keeps the list, and sets one exact alarm per reminder with
 * [AlarmManager.setExactAndAllowWhileIdle]. Alarms survive the app being closed and the phone
 * being offline; they are set again from the kept list after a reboot or a clock change. A firing
 * the worker no longer lists (acknowledged, moved, cancelled) loses its alarm at the next sync.
 */
object ReminderAlarms {
    private const val PREFS = "alongside_reminders"
    private const val KEY_UPCOMING = "upcoming"
    private const val KEY_SCHEDULED = "scheduled_codes"
    const val HORIZON_HOURS = 168
    private const val REFRESH_REQUEST_CODE = 0x52454d

    private val listSerializer = ListSerializer(UpcomingReminder.serializer())

    /** Fetch the upcoming firings and set alarms for them. Quietly keeps the old list when offline. */
    suspend fun refresh(context: Context, settings: Settings) {
        if (!settings.isConnected || settings.sampleMode) {
            clear(context)
            return
        }
        val items = runCatching {
            val reply = AlongsideApi(settings.serverUrl, settings.token).upcomingReminders(HORIZON_HOURS)
            val array = reply["items"] as? JsonArray ?: return
            AlongsideApi.json.decodeFromJsonElement(listSerializer, array)
        }.getOrNull() ?: return
        save(context, items)
        schedule(context)
    }

    /** Whether any reminder is waiting to fire on this phone (the app asks for notification permission then). */
    fun hasUpcoming(context: Context): Boolean = load(context).isNotEmpty()

    /** Set alarms for the kept list, and cancel the ones for firings no longer in it. */
    fun schedule(context: Context) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        val now = Instant.now()
        val upcoming = load(context).filter { runCatching { Instant.parse(it.dueAt).isAfter(now) }.getOrDefault(false) }
        val wanted = upcoming.map { it.requestCode }.toSet()
        for (code in scheduledCodes(context) - wanted) {
            alarms.cancel(firePendingIntent(context, code, null))
        }
        for (item in upcoming) {
            val at = Instant.parse(item.dueAt).toEpochMilli()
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
        val intent = Intent(context, ReminderRescheduleReceiver::class.java).setAction(ReminderRescheduleReceiver.ACTION_REFRESH)
        return PendingIntent.getBroadcast(context, REFRESH_REQUEST_CODE, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** Cancel every alarm and forget the list (disconnected, sample mode or signed out). */
    fun clear(context: Context) {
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

    private fun save(context: Context, items: List<UpcomingReminder>) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_UPCOMING, AlongsideApi.json.encodeToString(listSerializer, items))
            .apply()
    }

    private fun load(context: Context): List<UpcomingReminder> {
        val text = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_UPCOMING, null) ?: return emptyList()
        return runCatching { AlongsideApi.json.decodeFromString(listSerializer, text) }.getOrDefault(emptyList())
    }
}

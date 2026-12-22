package com.atonal440.alongside.reminders

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.atonal440.alongside.data.AlongsideApi
import com.atonal440.alongside.data.Repository
import com.atonal440.alongside.data.Settings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.Instant

private val receiverScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

/** Runs [block] off the main thread while keeping the broadcast alive until it finishes. */
private fun BroadcastReceiver.runAsync(block: suspend () -> Unit) {
    val pending = goAsync()
    receiverScope.launch {
        try {
            block()
        } finally {
            pending.finish()
        }
    }
}

/** An alarm went off: show the reminder once, unless its firing has already expired. */
class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_FIRE) return
        val item = ReminderNotifications.readReminder(intent) ?: return
        runAsync {
            // An alarm set again by a refresh racing this one must not ring a second time.
            if (!ReminderAlarms.claimShown(context, item)) return@runAsync
            val expired = runCatching { Instant.now().isAfter(Instant.parse(item.expiresAt)) }.getOrDefault(false)
            if (!expired) ReminderNotifications.show(context, item)
        }
    }

    companion object {
        const val ACTION_FIRE = "com.atonal440.alongside.REMINDER_FIRE"
    }
}

/**
 * Done or Snooze on a reminder notification. The worker applies it (`reminder.acknowledge` or
 * `reminder.snooze`) through the same route the PWA's buttons use, keyed by the reminder and the
 * due time, so a tap that already landed from another device changes nothing. A snooze's reply
 * carries the snoozed firing, and its alarm is set at once. Offline, the notification comes back
 * quietly with a note so the button can be tried again. Calls are capped so the broadcast finishes
 * in time; the full sync that follows runs after it, as best effort.
 */
class ReminderActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = when (intent.action) {
            ACTION_DONE -> "done"
            ACTION_SNOOZE -> "snooze"
            else -> return
        }
        val item = ReminderNotifications.readReminder(intent) ?: return
        runAsync {
            val settings = Settings.load(context)
            if (!settings.isConnected || settings.sampleMode) {
                // The buttons can't work here; leave the reminder visible without them.
                ReminderNotifications.show(context, item, "Alongside isn't connected to a server, so this can't be updated.", quiet = true, actions = false)
                return@runAsync
            }
            val reply = runCatching {
                AlongsideApi(settings.serverUrl, settings.token).reminderAction(item.reminderId, item.dueAt, action, ACTION_TIMEOUT_SECONDS)
            }
            val body = reply.getOrNull()
            if (body == null) {
                ReminderNotifications.show(context, item, "Couldn't reach Alongside. Try again.", quiet = true)
                return@runAsync
            }
            val result = runCatching { body["result"]?.jsonPrimitive?.content }.getOrNull()
            if (result == "unchanged") {
                ReminderNotifications.show(context, item.copy(body = null), "Nothing changed: this reminder was already updated elsewhere.", quiet = true, actions = false)
                return@runAsync
            }
            ReminderNotifications.cancel(context, item)
            if (result == "snoozed") {
                val next = (body["next"] as? JsonObject)?.let {
                    runCatching { AlongsideApi.json.decodeFromJsonElement(UpcomingReminder.serializer(), it) }.getOrNull()
                }
                // The reply names the snoozed firing; without it, fetch the list so the snooze still rings.
                if (next != null) ReminderAlarms.applySnooze(context, settings, next) else ReminderAlarms.refresh(context, settings)
            }
            if (result == "acknowledged") ReminderAlarms.applyDone(context, settings, item)
            // Widgets and lists catch up; best effort after the broadcast ends.
            Repository.get(context).refreshInBackground()
        }
    }

    companion object {
        const val ACTION_DONE = "com.atonal440.alongside.REMINDER_DONE"
        const val ACTION_SNOOZE = "com.atonal440.alongside.REMINDER_SNOOZE"
        private const val ACTION_TIMEOUT_SECONDS = 8L
    }
}

/**
 * Alarms do not survive a reboot or an app update, and a clock change can move them: set them
 * again from the kept list, then fetch the list fresh (no full sync, so the broadcast stays short).
 * Exported for the system broadcasts only; the half-hourly refresh has its own private receiver.
 */
class ReminderRescheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" -> Unit
            else -> return
        }
        runAsync {
            ReminderAlarms.reschedule(context)
            ReminderAlarms.refresh(context, Settings.load(context))
        }
    }
}

/** The half-hourly wake-up while the app is closed: fetch the upcoming list and set its alarms. */
class ReminderRefreshReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_REFRESH) return
        runAsync { ReminderAlarms.refresh(context, Settings.load(context)) }
    }

    companion object {
        const val ACTION_REFRESH = "com.atonal440.alongside.REMINDER_REFRESH"
    }
}

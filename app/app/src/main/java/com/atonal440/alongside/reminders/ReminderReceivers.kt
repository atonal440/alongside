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

/** An alarm went off: show the reminder unless its firing has already expired. */
class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_FIRE) return
        val item = ReminderNotifications.readReminder(intent) ?: return
        val expired = runCatching { Instant.now().isAfter(Instant.parse(item.expiresAt)) }.getOrDefault(false)
        if (!expired) ReminderNotifications.show(context, item)
    }

    companion object {
        const val ACTION_FIRE = "com.atonal440.alongside.REMINDER_FIRE"
    }
}

/**
 * Done or Snooze on a reminder notification. The worker applies it (`reminder.acknowledge` or
 * `reminder.snooze`) through the same route the PWA's buttons use, keyed by the reminder and the
 * due time, so a tap that already landed from another device changes nothing. Offline, the
 * notification comes back with a note so the button can be tried again.
 */
class ReminderActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = when (intent.action) {
            ACTION_DONE -> "done"
            ACTION_SNOOZE -> "snooze"
            else -> return
        }
        val item = ReminderNotifications.readReminder(intent) ?: return
        ReminderNotifications.cancel(context, item)
        runAsync {
            val settings = Settings.load(context)
            if (!settings.isConnected || settings.sampleMode) return@runAsync
            val reply = runCatching { AlongsideApi(settings.serverUrl, settings.token).reminderAction(item.reminderId, item.dueAt, action) }
            val result = reply.getOrNull()?.get("result")?.jsonPrimitive?.content
            when {
                reply.isFailure -> ReminderNotifications.show(context, item, "Couldn't reach Alongside. Try again.")
                result == "unchanged" -> ReminderNotifications.show(context, item.copy(body = null), "Nothing changed: this reminder was already updated elsewhere.")
                else -> Repository.get(context).refresh()
            }
        }
    }

    companion object {
        const val ACTION_DONE = "com.atonal440.alongside.REMINDER_DONE"
        const val ACTION_SNOOZE = "com.atonal440.alongside.REMINDER_SNOOZE"
    }
}

/**
 * Alarms do not survive a reboot or an app update: set them again from the kept list, then sync.
 * Also the half-hourly refresh while the app is closed.
 */
class ReminderRescheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" -> ReminderAlarms.schedule(context)
            ACTION_REFRESH -> Unit
            else -> return
        }
        // A full sync, so the widgets and the kept list catch up too; it ends by refreshing the alarms.
        runAsync { Repository.get(context).refresh() }
    }

    companion object {
        const val ACTION_REFRESH = "com.atonal440.alongside.REMINDER_REFRESH"
    }
}

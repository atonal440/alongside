package com.atonal440.alongside.reminders

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.atonal440.alongside.MainActivity
import com.atonal440.alongside.R

/** Posting reminder notifications, with Done and Snooze 10 min buttons. */
object ReminderNotifications {
    const val CHANNEL_ID = "reminders"

    private const val EXTRA_REMINDER_ID = "com.atonal440.alongside.REMINDER_ID"
    private const val EXTRA_TASK_ID = "com.atonal440.alongside.REMINDER_TASK_ID"
    private const val EXTRA_TITLE = "com.atonal440.alongside.REMINDER_TITLE"
    private const val EXTRA_BODY = "com.atonal440.alongside.REMINDER_BODY"
    private const val EXTRA_FIRE_AT = "com.atonal440.alongside.REMINDER_FIRE_AT"
    private const val EXTRA_DUE_AT = "com.atonal440.alongside.REMINDER_DUE_AT"
    private const val EXTRA_EXPIRES_AT = "com.atonal440.alongside.REMINDER_EXPIRES_AT"

    fun putReminder(intent: Intent, item: UpcomingReminder): Intent = intent
        .putExtra(EXTRA_REMINDER_ID, item.reminderId)
        .putExtra(EXTRA_TASK_ID, item.taskId)
        .putExtra(EXTRA_TITLE, item.title)
        .putExtra(EXTRA_BODY, item.body)
        .putExtra(EXTRA_FIRE_AT, item.fireAt)
        .putExtra(EXTRA_DUE_AT, item.dueAt)
        .putExtra(EXTRA_EXPIRES_AT, item.expiresAt)

    fun readReminder(intent: Intent): UpcomingReminder? {
        val id = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return null
        return UpcomingReminder(
            reminderId = id,
            taskId = intent.getStringExtra(EXTRA_TASK_ID),
            title = intent.getStringExtra(EXTRA_TITLE) ?: "Reminder",
            body = intent.getStringExtra(EXTRA_BODY),
            fireAt = intent.getStringExtra(EXTRA_FIRE_AT) ?: return null,
            dueAt = intent.getStringExtra(EXTRA_DUE_AT) ?: return null,
            expiresAt = intent.getStringExtra(EXTRA_EXPIRES_AT) ?: return null,
        )
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "Reminders", NotificationManager.IMPORTANCE_HIGH)
            .apply { description = "Reminders you set in Alongside, when they come due." }
        manager.createNotificationChannel(channel)
    }

    fun canPost(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    /** Show the reminder. [note] adds a line, such as a retry hint after a button could not reach the worker. */
    /**
     * Post (or update) the reminder's notification. [quiet] updates it in place without sound or
     * vibration (a note after a button tap); [actions] false leaves the buttons off.
     */
    fun show(context: Context, item: UpcomingReminder, note: String? = null, quiet: Boolean = false, actions: Boolean = true) {
        if (!canPost(context)) return
        ensureChannel(context)
        val open = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .apply { item.taskId?.let { putExtra(MainActivity.EXTRA_TASK_ID, it) } }
        val text = listOfNotNull(item.body, note).joinToString("\n").ifBlank { null }
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_widget_mark)
            .setContentTitle(item.title)
            .apply { if (text != null) setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text)) }
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setOnlyAlertOnce(quiet)
            .setSilent(quiet)
            .setContentIntent(PendingIntent.getActivity(context, item.requestCode, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            .apply {
                if (actions) {
                    addAction(0, "Done", actionIntent(context, item, ReminderActionReceiver.ACTION_DONE))
                    addAction(0, "Snooze 10 min", actionIntent(context, item, ReminderActionReceiver.ACTION_SNOOZE))
                }
            }
            .build()
        try {
            NotificationManagerCompat.from(context).notify(item.requestCode, notification)
        } catch (_: SecurityException) {
            // Permission was withdrawn between the check and the post.
        }
    }

    fun cancel(context: Context, item: UpcomingReminder) {
        NotificationManagerCompat.from(context).cancel(item.requestCode)
    }

    private fun actionIntent(context: Context, item: UpcomingReminder, action: String): PendingIntent {
        val intent = putReminder(Intent(context, ReminderActionReceiver::class.java).setAction(action), item)
        // Distinct request codes per button, so Done and Snooze keep their own extras.
        val code = item.requestCode * 31 + action.hashCode()
        return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}

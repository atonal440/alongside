package com.atonal440.alongside.appearance

import android.app.Activity
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.widget.AlongsideWidgets
import java.time.LocalDate
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * The launcher icon follows the day's palette. Each palette has its own launcher alias (see the manifest,
 * `.icon.Lavender` and so on); exactly one is enabled at a time and the others are hidden.
 */
object LauncherIcon {
    private const val PACKAGE = "com.atonal440.alongside"

    private fun component(context: Context, paletteId: String) =
        ComponentName(context, "$PACKAGE.icon.${paletteId.replaceFirstChar { it.uppercase() }}")

    /** Whether [activity]'s task was opened by one of the icon entries. Android removes such a task when its entry is hidden. */
    fun opened(activity: Activity): Boolean {
        val tasks = (activity.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).appTasks
        // A task can go away between the two calls, and taskInfo then throws.
        val task = tasks.firstNotNullOfOrNull { t -> runCatching { t.taskInfo }.getOrNull()?.takeIf { it.persistentId == activity.taskId } }
        return task?.baseIntent?.component?.className?.startsWith("$PACKAGE.icon.") == true
    }

    /** [sync] off the main thread: it makes several package-manager calls. */
    fun syncInBackground(context: Context) {
        val app = context.applicationContext
        iconScope.launch { runCatching { sync(app) } }
    }

    /** Shows the icon for [today] under the saved theme choices, then arranges to do it again at midnight. */
    fun sync(context: Context, today: LocalDate = Clock.today()) {
        val app = context.applicationContext
        val target = ThemeStore.current(app).iconPaletteFor(today).id
        val pm = app.packageManager
        // Enable the new entry before hiding the old ones, so the launcher always has one.
        Palettes.all.sortedBy { it.id != target }.forEach { set(pm, component(app, it.id), it.id == Palettes.default.id, it.id == target) }
        scheduleMidnight(app)
    }

    private fun set(pm: PackageManager, name: ComponentName, enabledInManifest: Boolean, enable: Boolean) {
        val now = when (pm.getComponentEnabledSetting(name)) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED -> false
            else -> enabledInManifest
        }
        if (now == enable) return
        val state = if (enable) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        pm.setComponentEnabledSetting(name, state, PackageManager.DONT_KILL_APP)
    }

    /** An inexact alarm just after local midnight; the launcher can lag it by a few minutes, which is fine for an icon. */
    private fun scheduleMidnight(context: Context) {
        val alarm = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val at = Clock.today().plusDays(1).atStartOfDay(Clock.zone).plusSeconds(30).toInstant().toEpochMilli()
        val intent = PendingIntent.getBroadcast(
            context, 0x1C0, Intent(context, IconRefreshReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        alarm.set(AlarmManager.RTC, at, intent)
    }
}

/** Runs at midnight, after a reboot or app update, and when the clock or time zone changes. */
class IconRefreshReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val pending = goAsync()
        val app = context.applicationContext
        iconScope.launch {
            try {
                runCatching { LauncherIcon.sync(app) }
                // The widgets take the day's palette too, so they redraw when the day rolls over (or the clock changes).
                AlongsideWidgets.updateAll(app)
            } finally {
                pending.finish()
            }
        }
    }
}

private val iconScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

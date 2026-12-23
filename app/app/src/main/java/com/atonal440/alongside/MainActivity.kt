package com.atonal440.alongside

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.atonal440.alongside.appearance.LauncherIcon
import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.rememberToday
import com.atonal440.alongside.ui.AlongsideApp
import com.atonal440.alongside.ui.AppViewModel
import com.atonal440.alongside.reminders.ReminderAlarms
import com.atonal440.alongside.reminders.ReminderNotifications
import com.atonal440.alongside.ui.theme.AlongsideTheme

class MainActivity : ComponentActivity() {
    private val vm: AppViewModel by viewModels()

    /** Asked once, the first time a reminder is waiting to fire on this phone (Android 13+). */
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) handle(intent)
        setContent {
            val theme by vm.theme.collectAsStateWithLifecycle()
            val today by rememberToday()
            val dark = when (theme.mode) {
                ThemeMode.Light -> false
                ThemeMode.Dark -> true
                ThemeMode.System -> isSystemInDarkTheme()
            }
            // The bars follow the chosen mode, not just the phone's, so their icons stay readable.
            DisposableEffect(dark) {
                val bars = if (dark) SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
                else SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
                enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
                onDispose { }
            }
            // A new wallpaper restarts the activity, which reads the phone's colors again.
            val palette = remember(theme, today) { theme.palette(this, today) }
            AlongsideTheme(darkTheme = dark, themePalette = palette) {
                AlongsideApp(vm)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        LauncherIcon.syncInBackground(this)
        vm.repo.refreshInBackground()
        askForNotificationsIfNeeded()
    }

    private fun askForNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || ReminderNotifications.canPost(this)) return
        if (!ReminderAlarms.hasUpcoming(this)) return
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        if (prefs.getBoolean(ASKED_NOTIFICATIONS, false)) return
        prefs.edit().putBoolean(ASKED_NOTIFICATIONS, true).apply()
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    /** Widgets launch the app with one of these extras. */
    private fun handle(intent: Intent?) {
        intent ?: return
        if (intent.getBooleanExtra(EXTRA_NEW_TASK, false)) vm.newTaskRequested.value = true
        intent.getStringExtra(EXTRA_TASK_ID)?.let(vm::open)
    }

    companion object {
        const val EXTRA_NEW_TASK = "com.atonal440.alongside.NEW_TASK"
        const val EXTRA_TASK_ID = "com.atonal440.alongside.TASK_ID"
        private const val PREFS = "alongside_reminders_ui"
        private const val ASKED_NOTIFICATIONS = "asked_notifications"
    }
}

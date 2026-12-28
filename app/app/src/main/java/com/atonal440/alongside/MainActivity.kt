package com.atonal440.alongside

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.window.OnBackInvokedDispatcher
import android.window.SystemOnBackInvokedCallbacks
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import com.atonal440.alongside.appearance.LauncherIcon
import com.atonal440.alongside.ui.AlongsideApp
import com.atonal440.alongside.ui.AppViewModel
import com.atonal440.alongside.ui.setAlongsideContent
import com.atonal440.alongside.reminders.ReminderAlarms
import com.atonal440.alongside.reminders.ReminderNotifications

class MainActivity : ComponentActivity() {
    private val vm: AppViewModel by viewModels()

    /** Asked once, the first time a reminder is waiting to fire on this phone (Android 13+). */
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (LauncherIcon.opened(this)) {
            // This task was opened from an icon by a version before LauncherActivity, so changing the icon would close it.
            val open = LauncherActivity.openApp(this).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK)
            if (savedInstanceState == null) intent.extras?.let(open::putExtras)
            startActivity(open)
            finish()
            return
        }
        enableEdgeToEdge()
        leaveOpenOnBack()
        if (savedInstanceState == null) handle(intent)
        setAlongsideContent(vm) { AlongsideApp(vm) }
    }

    /**
     * Back on the first screen puts the app in the background, where the icon finds it as it was. Android 12 and later do
     * this by themselves only for an activity the home screen opened, and [LauncherActivity] opens this one.
     * Set before the content, so that the screens' own back handling comes first.
     */
    private fun leaveOpenOnBack() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
            // The system's own callback keeps the back-to-home preview.
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                SystemOnBackInvokedCallbacks.moveTaskToBackCallback(this),
            )
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            onBackPressedDispatcher.addCallback(this) { moveTaskToBack(true) }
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

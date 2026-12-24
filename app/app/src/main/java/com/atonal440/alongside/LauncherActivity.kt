package com.atonal440.alongside

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle

/**
 * What every launcher icon opens: it starts [MainActivity] in its own task and finishes without showing anything.
 *
 * Changing the icon hides the entry the app was opened from, and Android then removes any task that entry started, even
 * one in use, which looks like a crash. A task started here belongs to [MainActivity], which is never hidden.
 */
class LauncherActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        startActivity(openApp(this))
        finish()
    }

    companion object {
        /** Brings the app to the front as it was left, or starts it. */
        fun openApp(context: Context): Intent =
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}

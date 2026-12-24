package com.atonal440.alongside

import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import com.atonal440.alongside.ui.theme.Palettes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Changing the launcher icon must not close the app: the icon entries never own the task the app runs in. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class LauncherActivityTest {
    /** Holds the app's frame clock; a real one never stops drawing here and fills the test's memory. */
    @get:Rule val rule = createEmptyComposeRule()

    private val app = ApplicationProvider.getApplicationContext<android.app.Application>()

    private fun activities(): Map<String, ActivityInfo> =
        app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_ACTIVITIES or PackageManager.MATCH_DISABLED_COMPONENTS)
            .activities!!.associateBy { it.name }

    @Test
    fun `every icon entry opens the hand-over activity, in a task apart from the app's`() {
        val all = activities()
        val icons = all.values.filter { it.name.startsWith("com.atonal440.alongside.icon.") }
        assertEquals(Palettes.all.size, icons.size)
        icons.forEach { assertEquals(it.name, LauncherActivity::class.java.name, it.targetActivity) }
        assertNull(all.getValue(LauncherActivity::class.java.name).taskAffinity)
        assertNotNull(all.getValue(MainActivity::class.java.name).taskAffinity)
    }

    @Test
    fun `the hand-over opens the app in a task of its own and finishes`() {
        val activity = Robolectric.buildActivity(LauncherActivity::class.java).create().get()
        val started = shadowOf(activity).nextStartedActivity
        assertEquals(MainActivity::class.java.name, started.component?.className)
        assertTrue(started.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
        assertTrue(activity.isFinishing)
    }

    @Test
    fun `Back on the first screen leaves the app open in the background`() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity {
                it.onBackPressedDispatcher.onBackPressed()
                assertFalse(it.isFinishing)
            }
        }
    }
}

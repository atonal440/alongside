package com.atonal440.alongside

import android.content.Intent
import android.os.Looper
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import com.atonal440.alongside.data.Repository
import com.atonal440.alongside.data.Settings
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class ShareActivityTest {
    @get:Rule val rule = createEmptyComposeRule()

    private val app = ApplicationProvider.getApplicationContext<android.app.Application>()
    private val share = Intent(Intent.ACTION_SEND).setType("text/plain")
        .setPackage(app.packageName)
        .putExtra(Intent.EXTRA_SUBJECT, "Leek soup")
        .putExtra(Intent.EXTRA_TEXT, "https://example.com/soup")

    @Test
    fun `the share menu offers Alongside for text`() {
        val found = app.packageManager.queryIntentActivities(share, 0).map { it.activityInfo.name }
        assertEquals(listOf(ShareActivity::class.java.name), found)
    }

    @Test
    fun `sharing fills in the sheet, and saving it files the task and closes`() {
        val repo = Repository.get(app)
        runBlocking { repo.updateSettings(Settings(sampleMode = true)) }
        ActivityScenario.launch<ShareActivity>(Intent(share).setClass(app, ShareActivity::class.java)).use { scenario ->
            lateinit var activity: ShareActivity
            scenario.onActivity { activity = it }
            rule.onNode(hasSetTextAction() and hasText("Leek soup")).assertIsDisplayed()
            rule.mainClock.autoAdvance = false
            repeat(2) { rule.onNodeWithText("Add task").performClick() }
            rule.mainClock.autoAdvance = true
            rule.waitUntil(5_000) { repo.workspace.value.tasks.any { it.title == "Leek soup" } }
            // The save finishes on the main thread, which a test has to run itself.
            fun settled(check: () -> Boolean) = rule.waitUntil(5_000) { shadowOf(Looper.getMainLooper()).idle(); check() }
            settled { ShadowToast.getTextOfLatestToast() == "Added to Alongside" }
            assertEquals("https://example.com/soup", repo.workspace.value.tasks.single { it.title == "Leek soup" }.notes)
            settled { scenario.state == Lifecycle.State.DESTROYED || activity.isFinishing }
        }
    }

    @Test
    fun `before setup it opens the app instead`() {
        runBlocking { Repository.get(app).updateSettings(Settings()) }
        ActivityScenario.launch<ShareActivity>(Intent(share).setClass(app, ShareActivity::class.java)).use {
            assertEquals(MainActivity::class.java.name, shadowOf(app).nextStartedActivity?.component?.className)
            assertTrue(ShadowToast.getTextOfLatestToast().startsWith("Set up Alongside"))
        }
    }
}

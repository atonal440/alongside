package com.atonal440.alongside

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.atonal440.alongside.data.Settings
import com.atonal440.alongside.reminders.ReminderAlarms
import com.atonal440.alongside.reminders.UpcomingReminder
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class ReminderAlarmsTest {
    private lateinit var context: Context
    private val connected = Settings(serverUrl = "https://example.com", token = "secret", sampleMode = false)
    private val sample = UpcomingReminder(
        reminderId = "r_abc",
        taskId = "t_1",
        title = "Take meds",
        body = "With water",
        fireAt = "2099-06-09T12:00:00Z",
        dueAt = "2099-06-09T12:00:00Z",
        expiresAt = "2099-06-09T14:00:00Z",
    )

    @Before
    fun setUp() = runBlocking {
        context = ApplicationProvider.getApplicationContext()
        Settings.save(context, connected)
        ReminderAlarms.clear(context)
    }

    @Test
    fun `UpcomingReminder derives stable key and requestCode`() {
        assertEquals("r_abc@2099-06-09T12:00:00Z", sample.key)
        assertEquals("r_abc".hashCode(), sample.requestCode)
    }

    @Test
    fun `hasUpcoming caches snooze state and clear resets it`() = runBlocking {
        assertFalse(ReminderAlarms.hasUpcoming(context))
        ReminderAlarms.applySnooze(context, connected, sample)
        assertTrue(ReminderAlarms.hasUpcoming(context))
        ReminderAlarms.clear(context)
        assertFalse(ReminderAlarms.hasUpcoming(context))
    }

    @Test
    fun `claimShown returns true once per reminder firing key`() = runBlocking {
        assertTrue(ReminderAlarms.claimShown(context, sample))
        assertFalse(ReminderAlarms.claimShown(context, sample))
        val nextFiring = sample.copy(dueAt = "2099-06-10T12:00:00Z")
        assertTrue(ReminderAlarms.claimShown(context, nextFiring))
    }

    @Test
    fun `a rung firing stays rung while it is off the list, until it expires`() = runBlocking {
        val expired = sample.copy(reminderId = "r_old", expiresAt = "2020-01-01T00:00:00Z")
        assertTrue(ReminderAlarms.claimShown(context, sample))
        assertTrue(ReminderAlarms.claimShown(context, expired))
        // The kept list is replaced by one without either firing, as when their tasks are finished.
        ReminderAlarms.applySnooze(context, connected, sample.copy(reminderId = "r_other"))
        assertFalse(ReminderAlarms.claimShown(context, sample))
        assertTrue(ReminderAlarms.claimShown(context, expired))
    }

    @Test
    fun `Done forgets the firing, so arming the reminder again for the same time rings`() = runBlocking {
        ReminderAlarms.applySnooze(context, connected, sample)
        assertTrue(ReminderAlarms.claimShown(context, sample))
        ReminderAlarms.applyDone(context, connected, sample)
        assertFalse(ReminderAlarms.hasUpcoming(context))
        assertTrue(ReminderAlarms.claimShown(context, sample))
    }
}

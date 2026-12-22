package com.atonal440.alongside

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.atonal440.alongside.data.Repository
import com.atonal440.alongside.data.Settings
import com.atonal440.alongside.domain.CurrentFilter
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.READY
import com.atonal440.alongside.domain.on
import com.atonal440.alongside.ui.AppViewModel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The saved filter verbs, over sample data: queued and shown, never sent. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class FilterWritesTest {
    private lateinit var repo: Repository
    private lateinit var vm: AppViewModel
    private val ws get() = repo.workspace.value
    private val current: CurrentFilter get() = vm.filter.value.on(ws)

    @Before fun load() = runBlocking {
        repo = Repository.get(ApplicationProvider.getApplicationContext())
        repo.updateSettings(Settings(sampleMode = false))
        repo.updateSettings(Settings(sampleMode = true))
        vm = AppViewModel(ApplicationProvider.getApplicationContext())
    }

    private fun waitFor(what: String, done: () -> Boolean) {
        val until = System.nanoTime() + 5_000_000_000
        while (!done()) {
            check(System.nanoTime() < until) { "Timed out waiting for $what" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    @Test fun `a filter is saved last, changed, moved and deleted`() = runBlocking {
        repo.createFilter("f_newone", "Someday", READY.copy(show = listOf(QueryShow.Someday)))
        assertEquals(listOf("f_errands", "f_short", "f_newone"), ws.savedFilters.map { it.id })
        assertTrue(repo.editFilter("f_newone", title = "Maybe"))
        assertEquals("Maybe", ws.filter("f_newone")!!.title)
        repo.moveFilter("f_newone", -1)
        repo.moveFilter("f_newone", -1)
        repo.moveFilter("f_newone", -1)
        assertEquals(listOf("f_newone", "f_errands", "f_short"), ws.savedFilters.map { it.id })
        repo.deleteFilter("f_newone")
        assertNull(ws.filter("f_newone"))
        assertFalse(repo.editFilter("f_newone", title = "Back"))
    }

    @Test fun `saving a list opens it, and its changes are kept until saved`() {
        vm.quickView(QueryShow.Someday)
        vm.search("reed ")
        assertEquals("reed ", current.query!!.text)
        vm.createFilter(" Reeds ", current.query!!)
        waitFor("the new filter to be followed") { vm.follow(ws); vm.filter.value.openId != null && vm.filter.value.draft == null }
        assertEquals("Reeds" to "reed", current.saved!!.title to current.query!!.text)

        vm.search("cane")
        assertTrue(current.changed)
        vm.saveFilterChanges()
        waitFor("the change to be saved") { vm.follow(ws); vm.filter.value.draft == null }
        assertEquals("cane" to false, current.query!!.text to current.changed)

        // A quick view leaves the filter as it is.
        vm.quickView(QueryShow.Ready)
        assertTrue(current.isPlainReady)
        vm.openFilter("f_errands")
        vm.openFilter("f_errands")
        assertTrue(current.isPlainReady)
    }

    @Test fun `changes to a filter deleted meanwhile become a list of one's own`() {
        vm.openFilter("f_errands")
        vm.search("key")
        runBlocking { repo.deleteFilter("f_errands") }
        vm.saveFilterChanges()
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(current.saved)
        assertEquals("key", current.query!!.text)
    }
}

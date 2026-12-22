package com.atonal440.alongside

import androidx.test.core.app.ApplicationProvider
import com.atonal440.alongside.data.ProjectStatus
import com.atonal440.alongside.data.Repository
import com.atonal440.alongside.data.Settings
import com.atonal440.alongside.domain.projectSiblings
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The project and subtask verbs, over sample data: queued and shown, never sent. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class ProjectWritesTest {
    private lateinit var repo: Repository
    private val ws get() = repo.workspace.value
    private fun siblings(id: String) = ws.projectSiblings(ws.project(id)!!).map { it.id }

    @Before
    fun load() = runBlocking {
        repo = Repository.get(ApplicationProvider.getApplicationContext())
        // The repository outlives a test, so each starts by leaving sample mode and coming back to a fresh copy.
        repo.updateSettings(Settings(sampleMode = false))
        repo.updateSettings(Settings(sampleMode = true))
        Unit
    }

    @Test
    fun `a project is created, renamed, moved, archived and deleted`() = runBlocking {
        repo.createProject("p_new", "Errands", "p_house")
        assertEquals(listOf("p_garden", "p_music", "p_new"), siblings("p_new"))
        repo.updateProject("p_new", "Errands", null, "Errands", "p_house")
        repo.updateProject("p_new", "Shopping", null, "Errands", null)
        assertEquals("Shopping" to null, ws.project("p_new")!!.let { it.title to it.parent_id })
        repo.archiveProject("p_new")
        assertEquals(ProjectStatus.ARCHIVED, ws.project("p_new")!!.status)
        repo.deleteProject("p_new")
        assertNull(ws.project("p_new"))
        // One with subprojects stays: the server would refuse it.
        repo.deleteProject("p_house")
        assertEquals("Home", ws.project("p_house")!!.title)
    }

    @Test
    fun `two quick moves count together`() = runBlocking {
        val before = siblings("p_house").filter { it != "p_alongside" }
        listOf(async { repo.moveProject("p_alongside", 1) }, async { repo.moveProject("p_alongside", 1) }).awaitAll()
        assertEquals(before.take(2) + "p_alongside" + before.drop(2), siblings("p_house"))
        repeat(5) { repo.moveProject("p_alongside", 1) }
        assertEquals(before + "p_alongside", siblings("p_house"))
    }

    @Test
    fun `subtasks are added at the end, moved and made their own task`() = runBlocking {
        fun steps() = ws.children("t_duties").map { it.title }
        repo.addSubtask("t_duties", "Ship it")
        repo.addSubtask("t_duties", "Celebrate")
        assertEquals(listOf("Ship it", "Celebrate"), steps().takeLast(2))
        val added = ws.children("t_duties").first { it.title == "Ship it" }
        assertEquals("p_alongside", added.project_id)
        repo.moveSubtask(added.id, -1)
        assertEquals("Ship it", steps()[3])
        repo.detachSubtask(added.id)
        assertEquals(5, steps().size)
        assertEquals("p_alongside" to null, ws.task(added.id)!!.let { it.project_id to it.parent_id })
    }
}

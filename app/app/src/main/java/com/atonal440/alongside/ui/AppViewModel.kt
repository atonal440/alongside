package com.atonal440.alongside.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.atonal440.alongside.appearance.LauncherIcon
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.appearance.ThemeStore
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.data.Repository
import com.atonal440.alongside.data.Settings
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.sync.mintId
import com.atonal440.alongside.data.ai.OnDeviceQuickAdd
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.Filters
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.NapChoice
import com.atonal440.alongside.domain.PlanningDraft
import com.atonal440.alongside.domain.SeriesDraft
import com.atonal440.alongside.domain.Show
import com.atonal440.alongside.domain.taggedWith
import com.atonal440.alongside.domain.TaskEditDraft
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.time.LocalDate
import java.time.LocalTime

enum class Tab { Tasks, Projects, Routines }

/** A completed task the snackbar can still take back. */
data class UndoableCompletion(val taskId: String, val title: String, val spawnedId: String?)

class AppViewModel(app: Application) : AndroidViewModel(app) {
    val repo = Repository.get(app)

    val settings = repo.settings

    /** Light/dark and palette choices, saved on this phone. */
    val theme: StateFlow<ThemePrefs> = ThemeStore.state(app)

    fun setTheme(prefs: ThemePrefs) {
        ThemeStore.update(getApplication(), prefs)
        LauncherIcon.syncInBackground(getApplication())
    }
    val needsAttention = repo.needsAttention
    val sync = repo.sync
    val syncedAtMillis = repo.syncedAtMillis
    /** Naps end, focus lapses and windows open with no data change, so the board also rebuilds every minute. */
    private val minuteTicks = flow {
        var tick = 0
        while (true) {
            emit(tick++)
            delay(60_000)
        }
    }

    val board: StateFlow<Board> = combine(repo.board, minuteTicks) { b, _ ->
        // Rebuild only when the board is a minute old (a tick); a board just built for a data change is used as is.
        if (Clock.now().epochSecond - b.now.epochSecond < 30) b else Board(b.ws)
    }
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), repo.board.value)

    private val _filters = MutableStateFlow(Filters())
    val filters: StateFlow<Filters> = _filters.asStateFlow()

    private val _tab = MutableStateFlow(Tab.Tasks)
    val tab: StateFlow<Tab> = _tab.asStateFlow()

    /** Task ids opened in detail, newest last; the back button pops one. */
    private val _detail = MutableStateFlow<List<String>>(emptyList())
    val detail: StateFlow<List<String>> = _detail.asStateFlow()

    /** Project ids opened from the Projects tab, newest last; they sit under any open task. */
    private val _project = MutableStateFlow<List<String>>(emptyList())
    val project: StateFlow<List<String>> = _project.asStateFlow()

    private val _showSettings = MutableStateFlow(false)
    val showSettings: StateFlow<Boolean> = _showSettings.asStateFlow()

    private val _showTags = MutableStateFlow(false)
    val showTags: StateFlow<Boolean> = _showTags.asStateFlow()

    /** Set when a widget's "Add" button launched the app; the shell opens the new-task sheet. */
    val newTaskRequested = MutableStateFlow(false)

    val undo = MutableSharedFlow<UndoableCompletion>(extraBufferCapacity = 4)
    val messages = repo.messages

    fun refresh() = repo.refreshInBackground()

    fun selectTab(tab: Tab) { _tab.value = tab }
    fun open(taskId: String) {
        // Tags covers the whole app, so a task opened from a widget or a reminder would stay hidden under it.
        _showTags.value = false
        _detail.update { it + taskId }
    }
    fun back(): Boolean {
        if (_detail.value.isNotEmpty()) { _detail.update { it.dropLast(1) }; return true }
        if (_showTags.value) { _showTags.value = false; return true }
        if (_showSettings.value) { _showSettings.value = false; return true }
        if (_project.value.isNotEmpty()) { _project.update { it.dropLast(1) }; return true }
        if (_tab.value != Tab.Tasks) { _tab.value = Tab.Tasks; return true }
        return false
    }
    fun openSettings(open: Boolean) { _showSettings.value = open }
    fun openTags(open: Boolean) { _showTags.value = open }

    fun setFilters(filters: Filters) { _filters.value = filters }
    fun quickView(show: Show) { _filters.update { it.copy(show = setOf(show)) } }
    fun search(query: String) { _filters.update { it.copy(query = query) } }

    /** Tasks with no project have no page of their own; the task list narrows to them. */
    fun showInbox() {
        _filters.value = Filters(projects = setOf(INBOX))
        _tab.value = Tab.Tasks
    }

    fun showTag(tagId: String) {
        _filters.value = taggedWith(tagId)
        _showTags.value = false
        _tab.value = Tab.Tasks
    }

    /** Going to a project already in the stack, such as one above, returns to it. */
    fun openProject(id: String) = _project.update { stack -> stack.takeWhile { it != id } + id }

    /** Starts a new project and returns its id at once, so that a task being written can be filed in it. */
    fun createProject(title: String, parentId: String? = null, open: Boolean = false): String {
        val id = mintId("p")
        viewModelScope.launch {
            repo.createProject(id, title.trim(), parentId)
            if (!open) return@launch
            withTimeoutOrNull(1_000) { board.first { it.ws.project(id) != null } }
            openProject(id)
        }
        return id
    }

    fun updateProject(id: String, title: String, parentId: String?, wasTitle: String, wasParentId: String?) =
        viewModelScope.launch { repo.updateProject(id, title.trim(), parentId, wasTitle, wasParentId) }
    fun moveProject(id: String, by: Int) = viewModelScope.launch { repo.moveProject(id, by) }
    fun archiveProject(id: String) = viewModelScope.launch { repo.archiveProject(id) }
    fun deleteProject(id: String) = viewModelScope.launch {
        _project.update { stack -> stack.filterNot { it == id } }
        _filters.update { it.copy(projects = it.projects - id) }
        repo.deleteProject(id)
    }

    fun addSubtask(parentId: String, title: String) = viewModelScope.launch { repo.addSubtask(parentId, title.trim()) }
    fun moveSubtask(id: String, by: Int) = viewModelScope.launch { repo.moveSubtask(id, by) }
    fun detachSubtask(id: String) = viewModelScope.launch { repo.detachSubtask(id) }

    fun reopenProject(id: String) = viewModelScope.launch { repo.reopenProject(id) }

    fun complete(taskId: String) = viewModelScope.launch {
        val title = repo.workspace.value.task(taskId)?.title ?: return@launch
        val spawned = repo.complete(taskId)
        undo.tryEmit(UndoableCompletion(taskId, title, spawned))
    }

    fun undoComplete(item: UndoableCompletion) = viewModelScope.launch { repo.reopen(item.taskId, item.spawnedId) }
    fun reopen(taskId: String) = viewModelScope.launch { repo.reopen(taskId, spawnedId = null) }
    fun toggleFocus(taskId: String, focused: Boolean) = viewModelScope.launch { repo.setFocus(taskId, focused) }
    fun nap(taskId: String, choice: NapChoice) = viewModelScope.launch { repo.nap(taskId, choice.until()) }
    fun wake(taskId: String) = viewModelScope.launch { repo.wake(taskId) }
    fun delete(taskId: String) = viewModelScope.launch {
        // Leave the detail screen only when the delete is accepted; a refusal shows a message.
        if (!repo.hasSubtasks(taskId)) _detail.update { stack -> stack.filterNot { it == taskId } }
        repo.delete(taskId)
    }

    fun create(
        title: String,
        notes: String?,
        projectId: String?,
        plan: Boolean,
        due: LocalDate?,
        dueTime: LocalTime? = null,
        kickoffNote: String? = null,
        availableFrom: LocalDate? = null,
        waitingOn: List<String> = emptyList(),
        repeat: String? = null,
        planning: PlanningDraft = PlanningDraft(),
        onCreated: (String?) -> Unit = {},
    ) = viewModelScope.launch {
        val id = repo.create(
            title.trim(), notes?.trim()?.takeIf { it.isNotEmpty() }, projectId, plan, due, dueTime,
            kickoffNote?.trim()?.takeIf { it.isNotEmpty() }, availableFrom, waitingOn, repeat, planning,
        )
        onCreated(id)
    }

    fun editSeries(id: String, initial: SeriesDraft, draft: SeriesDraft) = viewModelScope.launch { repo.editSeries(id, initial, draft) }

    fun saveTag(id: String?, title: String) = viewModelScope.launch { repo.saveTag(id, title) }
    fun deleteTag(id: String) = viewModelScope.launch { repo.deleteTag(id) }

    fun editTask(task: Task, initial: TaskEditDraft, draft: TaskEditDraft) = viewModelScope.launch {
        repo.editTask(task, initial, draft)
    }

    fun setSeriesStatus(id: String, status: com.atonal440.alongside.data.DutyStatus) = viewModelScope.launch { repo.setSeriesStatus(id, status) }

    /** The on-device model behind the "Say it your way" field on the new-task sheet. */
    val quickAdd = OnDeviceQuickAdd()

    fun retryNeedsAttention() = viewModelScope.launch { repo.retryNeedsAttention() }
    fun discardNeedsAttention(seen: List<RetainedOp>) = viewModelScope.launch { repo.discardNeedsAttention(seen) }

    fun saveSettings(settings: Settings) {
        _showSettings.value = false
        viewModelScope.launch {
            if (!repo.updateSettings(settings)) repo.refresh()
        }
    }
}

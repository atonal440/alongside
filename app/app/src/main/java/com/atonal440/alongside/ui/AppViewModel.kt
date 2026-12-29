package com.atonal440.alongside.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.atonal440.alongside.appearance.LauncherIcon
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.appearance.ThemeStore
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.EditPart
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.data.Repository
import com.atonal440.alongside.data.Settings
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.sync.mintId
import com.atonal440.alongside.data.ai.OnDeviceQuickAdd
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.ChosenFilter
import com.atonal440.alongside.domain.INBOX_QUERY
import com.atonal440.alongside.domain.QUERY_TEXT_MAX
import com.atonal440.alongside.domain.QueryShow
import com.atonal440.alongside.domain.QuickAddDraft
import com.atonal440.alongside.domain.READY
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.changedTo
import com.atonal440.alongside.domain.on
import com.atonal440.alongside.domain.settled
import com.atonal440.alongside.domain.showing
import com.atonal440.alongside.domain.tidied
import com.atonal440.alongside.domain.NapChoice
import com.atonal440.alongside.domain.PlanningDraft
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.domain.SeriesDraft
import com.atonal440.alongside.domain.taggedWith
import com.atonal440.alongside.domain.TaskEditDraft
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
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
import kotlinx.coroutines.withContext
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
        val fresh = if (Clock.now().epochSecond - b.now.epochSecond < 30) b else Board(b.ws)
        // Worked out here, off the main thread; the list needs it at once.
        fresh.also { it.showCounts }
    }
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), repo.board.value)

    private val _filter = MutableStateFlow(ChosenFilter())
    /** What was picked over the task list. [on] says what that comes to now. */
    val filter: StateFlow<ChosenFilter> = _filter.asStateFlow()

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

    /** The review of refused changes, over Settings. */
    private val _showReview = MutableStateFlow(false)
    val showReview: StateFlow<Boolean> = _showReview.asStateFlow()

    private val _showTags = MutableStateFlow(false)
    val showTags: StateFlow<Boolean> = _showTags.asStateFlow()

    /** Set when a widget's "Add" button launched the app; the shell opens the new-task sheet. */
    val newTaskRequested = MutableStateFlow(false)

    val undo = MutableSharedFlow<UndoableCompletion>(extraBufferCapacity = 4)
    val messages = repo.messages

    fun refresh() = repo.refreshInBackground()

    fun selectTab(tab: Tab) { _tab.value = tab }
    fun open(taskId: String) {
        // These cover the whole app, so a task opened from a widget or a reminder would stay hidden under them.
        _showTags.value = false
        _showReview.value = false
        _showSettings.value = false
        _detail.update { it + taskId }
    }
    fun back(): Boolean {
        if (_detail.value.isNotEmpty()) { _detail.update { it.dropLast(1) }; return true }
        if (_showTags.value) { _showTags.value = false; return true }
        if (_showReview.value) { _showReview.value = false; return true }
        if (_showSettings.value) { _showSettings.value = false; return true }
        if (_project.value.isNotEmpty()) { _project.update { it.dropLast(1) }; return true }
        if (_tab.value != Tab.Tasks) { _tab.value = Tab.Tasks; return true }
        return false
    }
    fun openReview(open: Boolean) { _showReview.value = open }
    fun openSettings(open: Boolean) { _showSettings.value = open }
    fun openTags(open: Boolean) { _showTags.value = open }

    /** Narrows the list to [query], as a change to the saved filter if one is open. */
    fun setQuery(query: TaskQuery) = _filter.update { it.changedTo(query, board.value.ws) }
    fun search(text: String) = _filter.value.on(board.value.ws).query?.let { setQuery(it.copy(text = text.take(QUERY_TEXT_MAX).ifEmpty { null })) }

    /** Changes the status alone, unless a saved filter is open: that is left for the plain view. */
    fun quickView(show: QueryShow) = _filter.update {
        val current = it.on(board.value.ws)
        ChosenFilter(draft = (current.query.takeIf { current.saved == null } ?: READY).showing(listOf(show)))
    }

    /** Opens a saved filter, or closes it when it is the open one. */
    fun openFilter(id: String) = _filter.update { if (it.openId == id) ChosenFilter() else ChosenFilter(id) }
    fun discardFilterChanges() = _filter.update { it.copy(draft = null) }

    private var followed: Workspace? = null

    /** The list now shows [ws]. A draft that has become what the open filter asks, by saving it say, has done its work. */
    fun follow(ws: Workspace) {
        _filter.update { it.settled(followed, ws) }
        followed = ws
    }

    /** Saves [query] as a new filter and opens it. */
    fun createFilter(title: String, query: TaskQuery) = viewModelScope.launch {
        val id = mintId("f")
        val stored = query.tidied()
        _filter.value = ChosenFilter(id, stored)
        repo.createFilter(id, title.trim(), stored)
    }

    /** Stores the changes made to the open filter. One deleted elsewhere meanwhile leaves them as a filter of their own. */
    fun saveFilterChanges() = viewModelScope.launch {
        val id = _filter.value.openId ?: return@launch
        val query = _filter.value.draft?.tidied() ?: return@launch
        repo.editFilter(id, query = query)
    }

    fun renameFilter(id: String, title: String) = viewModelScope.launch { repo.editFilter(id, title = title.trim()) }
    fun moveFilter(id: String, by: Int) = viewModelScope.launch { repo.moveFilter(id, by) }
    fun deleteFilter(id: String) = viewModelScope.launch {
        _filter.update { if (it.openId == id) ChosenFilter() else it }
        repo.deleteFilter(id)
    }

    /** Tasks with no project have no page of their own; the task list narrows to them. */
    fun showInbox() {
        _filter.value = ChosenFilter(draft = INBOX_QUERY)
        _tab.value = Tab.Tasks
    }

    fun showTag(tagId: String) {
        _filter.value = ChosenFilter(draft = taggedWith(tagId))
        _showTags.value = false
        _tab.value = Tab.Tasks
    }

    /** Going to a project already in the stack, such as one above, returns to it. */
    fun openProject(id: String) = _project.update { stack -> stack.takeWhile { it != id } + id }

    /** Starts a new project and returns its id at once, so that a task being written can be filed in it. */
    fun createProject(title: String, parentId: String? = null, open: Boolean = false): String {
        val id = mintId("p")
        viewModelScope.launch {
            // A task on its way into the project outlives this screen too (see create).
            withContext(NonCancellable) { repo.createProject(id, title.trim(), parentId) }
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
        withContext(NonCancellable) { repo.delete(taskId) }
    }

    /** Saves what the new-task sheet holds. */
    fun create(d: QuickAddDraft, onCreated: (String?) -> Unit = {}) = create(
        d.title,
        d.notes,
        d.projectId,
        d.plan,
        d.date,
        d.time.takeIf { d.date != null || d.recurrence != null },
        d.kickoff,
        d.availableFrom,
        d.waitingOn,
        d.recurrence,
        d.planning,
        d.steps,
        d.leadDays,
        onCreated,
    )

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
        steps: List<DutyStep> = emptyList(),
        leadDays: Int = 0,
        onCreated: (String?) -> Unit = {},
    ) = viewModelScope.launch {
        // Closing the share sheet right after the tap ends this scope, and must not take the task with it.
        val id = withContext(NonCancellable) {
            repo.create(
                title.trim(), notes?.trim()?.takeIf { it.isNotEmpty() }, projectId, plan, due, dueTime,
                kickoffNote?.trim()?.takeIf { it.isNotEmpty() }, availableFrom, waitingOn, repeat, planning, steps, leadDays,
            )
        }
        onCreated(id)
    }

    fun editSeries(id: String, initial: SeriesDraft, draft: SeriesDraft) = viewModelScope.launch { repo.editSeries(id, initial, draft) }

    fun setSeriesSteps(id: String, steps: List<DutyStep>) = viewModelScope.launch { repo.setSeriesSteps(id, steps) }

    fun saveTag(id: String?, title: String) = viewModelScope.launch { repo.saveTag(id, title) }
    fun deleteTag(id: String) = viewModelScope.launch { repo.deleteTag(id) }

    fun editTask(task: Task, initial: TaskEditDraft, draft: TaskEditDraft) = viewModelScope.launch {
        repo.editTask(task, initial, draft)
    }

    fun setSeriesStatus(id: String, status: com.atonal440.alongside.data.DutyStatus) = viewModelScope.launch { repo.setSeriesStatus(id, status) }

    fun setSeriesNext(id: String, from: String?, notBefore: String, next: String?) = viewModelScope.launch { repo.setSeriesNext(id, from, notBefore, next) }
    fun startSeriesEarly(id: String, occurrenceAt: String) = viewModelScope.launch { repo.startSeriesEarly(id, occurrenceAt) }

    /** Lets go of a task a series made; its screen closes with it. */
    fun skipOccurrence(taskId: String, finish: Boolean) = viewModelScope.launch {
        _detail.update { stack -> stack.filterNot { it == taskId } }
        withContext(NonCancellable) { repo.skipOccurrence(taskId, finish) }
    }

    /** The on-device model behind the "Say it your way" field on the new-task sheet. */
    val quickAdd = OnDeviceQuickAdd()

    fun retryNeedsAttention(seen: List<RetainedOp>, parts: Map<Long, Set<EditPart>>) = viewModelScope.launch { repo.retryNeedsAttention(seen, parts) }
    fun retryRefused(id: Long, parts: Set<EditPart>?) = viewModelScope.launch { repo.retryRefused(id, parts) }
    fun discardRefused(id: Long) = viewModelScope.launch { repo.discardRefused(id) }
    fun discardNeedsAttention(seen: List<RetainedOp>) = viewModelScope.launch { repo.discardNeedsAttention(seen) }

    fun saveSettings(settings: Settings) {
        _showSettings.value = false
        viewModelScope.launch {
            if (!repo.updateSettings(settings)) repo.refresh()
        }
    }
}

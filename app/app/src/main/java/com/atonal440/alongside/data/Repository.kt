package com.atonal440.alongside.data

import android.content.Context
import com.atonal440.alongside.data.sync.FileSyncStore
import com.atonal440.alongside.data.sync.EditPart
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.RetainedOp
import com.atonal440.alongside.data.sync.SyncEngine
import com.atonal440.alongside.data.sync.SyncStatus
import com.atonal440.alongside.data.sync.mintId
import com.atonal440.alongside.domain.Board
import com.atonal440.alongside.domain.Clock
import com.atonal440.alongside.domain.PlanningDraft
import com.atonal440.alongside.domain.SeriesDraft
import com.atonal440.alongside.domain.TaskEditDraft
import com.atonal440.alongside.domain.TaskQuery
import com.atonal440.alongside.domain.buildEditIntents
import com.atonal440.alongside.domain.PositionWrite
import com.atonal440.alongside.domain.buildSeriesIntents
import com.atonal440.alongside.domain.dueSchedule
import com.atonal440.alongside.domain.dropIntents
import com.atonal440.alongside.domain.STEPS_ON_THEIR_WAY
import com.atonal440.alongside.domain.awaitsSteps
import com.atonal440.alongside.domain.dutySchedule
import com.atonal440.alongside.domain.trimmed
import com.atonal440.alongside.domain.finishIntents
import com.atonal440.alongside.domain.isReadable
import com.atonal440.alongside.domain.placeAt
import com.atonal440.alongside.domain.placesFor
import com.atonal440.alongside.domain.projectSiblings
import com.atonal440.alongside.domain.planningChanges
import com.atonal440.alongside.domain.tagTitleProblem
import com.atonal440.alongside.domain.temporalPointFor
import com.atonal440.alongside.domain.toWire
import com.atonal440.alongside.domain.toWireJson
import com.atonal440.alongside.reminders.ReminderAlarms
import com.atonal440.alongside.widget.AlongsideWidgets
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime

/**
 * The one source of truth for the app and its widgets: a thin Android wrapper over [SyncEngine],
 * which is the phone's port of the PWA's sync engine (docs/android/sync.md). Screens call the
 * verbs below; each turns into guarded v2 commands, is shown at once and is sent in the background.
 */
class Repository private constructor(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private val _settings = MutableStateFlow(Settings.load(context))
    val settings: StateFlow<Settings> = _settings.asStateFlow()

    private val engine = SyncEngine(FileSyncStore(context.filesDir), apiFactory = {
        _settings.value.takeIf { it.isConnected && !it.sampleMode }?.let { AlongsideApi(it.serverUrl, it.token) }
    })

    val workspace: StateFlow<Workspace> = engine.workspace
    val syncedAtMillis: StateFlow<Long?> = engine.syncedAtMillis
    val sync: StateFlow<SyncStatus> = engine.status

    val board: StateFlow<Board> = engine.workspace
        .distinctUntilChanged(Workspace::sameContentAs)
        .map { Board(it) }
        .flowOn(Dispatchers.Default)
        .stateIn(scope, SharingStarted.Eagerly, Board(engine.workspace.value))

    /** Whether the last change made here is safe on this phone; false when its storage is full, say. */
    val stored: Boolean get() = engine.stored

    /** Changes the server refused, kept so they can be tried again or discarded. */
    val needsAttention: StateFlow<List<RetainedOp>> = engine.retained

    private val extraMessages = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val messages: Flow<String> = merge(engine.messages, extraMessages)

    init {
        // Widgets redraw only when workspace content changes (never on syncs that change nothing).
        scope.launch {
            engine.workspace
                .distinctUntilChanged(Workspace::sameContentAs)
                .collectLatest { AlongsideWidgets.updateAll(context) }
        }
    }

    private fun sourceKey(s: Settings) = if (s.sampleMode) SAMPLE_SOURCE else s.serverUrl.trim()

    /** Loads the stored queue and canonical copy once. Widgets call this before their first frame. */
    suspend fun ensureLoaded() {
        val s = _settings.value
        engine.load(sourceKey(s), if (s.sampleMode) SampleData.workspace() else null)
    }

    suspend fun updateSettings(settings: Settings): Boolean {
        val old = _settings.value
        val switchedSource = settings.sampleMode != old.sampleMode ||
            settings.serverUrl.trim() != old.serverUrl || settings.token.trim() != old.token
        Settings.save(context, settings)
        val saved = Settings.load(context)
        if (!switchedSource) {
            _settings.value = saved
            return false
        }
        // Writes queued for the old source don't belong to the new one. The new settings become
        // visible in the same step as the reset, so a sync can't pair the new server with the old queue.
        engine.reset(sourceKey(saved), if (saved.sampleMode) SampleData.workspace() else null) { _settings.value = saved }
        // Alarms set for the old server don't belong to the new one.
        ReminderAlarms.clear(context)
        if (saved.isConnected && !saved.sampleMode) {
            syncAndSetAlarms()
            return true
        }
        return false
    }

    suspend fun refresh() {
        ensureLoaded()
        syncAndSetAlarms()
    }

    /**
     * Sends queued writes, then pulls, then sets the phone's reminder alarms from the worker's upcoming list.
     * Writes made on the phone go through here too: finishing, deleting or moving a task changes which of its
     * reminders are still due, and the alarms already set would otherwise ring until the next refresh.
     */
    private suspend fun syncAndSetAlarms() {
        engine.sync()
        ReminderAlarms.refresh(context, _settings.value)
    }

    fun refreshInBackground() {
        scope.launch { refresh() }
    }

    /** For widgets: sync if the last pull is older than [maxAgeMillis] or writes are waiting. */
    fun refreshIfStale(maxAgeMillis: Long) {
        val settings = _settings.value
        if (!settings.isConnected || settings.sampleMode || engine.status.value == SyncStatus.Syncing) return
        val syncedAt = engine.syncedAtMillis.value
        if (engine.hasPendingWrites || syncedAt == null || System.currentTimeMillis() - syncedAt > maxAgeMillis) refreshInBackground()
    }

    /** Commits [intents] and shows them at once; sending happens in the background. */
    private suspend fun write(vararg intents: Intent) {
        ensureLoaded()
        engine.commit(intents.toList())
        scope.launch { syncAndSetAlarms() }
    }

    /** Marks a task done. False when it was not; the person has been told why. */
    suspend fun complete(id: String): Boolean {
        ensureLoaded()
        val ws = workspace.value
        val task = ws.task(id) ?: return false
        if (stepsOnTheirWay(task)) return false
        if (ws.tasks.any { it.parent_id == id && it.status == TaskStatus.PENDING }) {
            extraMessages.tryEmit(OPEN_SUBTASKS_BLOCK_COMPLETE)
            return false
        }
        write(Intent.Complete(id, null))
        return true
    }

    /** Undo for [complete]: reopen the task and drop the successor it spawned, if any. */
    suspend fun reopen(id: String, spawnedId: String?) {
        // The successor goes first, and the reopen waits on it, so a refused delete can't leave two pending copies.
        write(*listOfNotNull<Intent>(spawnedId?.let(Intent::Delete), Intent.Reopen(id, spawnedId)).toTypedArray())
    }

    suspend fun setFocus(id: String, focused: Boolean) {
        write(Intent.Focus(id, if (focused) Clock.endOfToday().toWire() else null))
    }

    /** Snoozes a task until [until], or to someday when null. */
    suspend fun nap(id: String, until: Instant?) {
        write(if (until == null) Intent.Defer(id, DeferKind.SOMEDAY) else Intent.Defer(id, DeferKind.UNTIL, until.toWire()))
    }

    suspend fun wake(id: String) {
        write(Intent.Defer(id, DeferKind.NONE))
    }

    /**
     * Deletes a task. The worker refuses to delete a task that has subtasks (done or not), so
     * that is checked here first, as the PWA does, rather than queueing a delete that can't land.
     * Returns false when refused.
     */
    suspend fun delete(id: String): Boolean {
        ensureLoaded()
        if (hasSubtasks(id)) {
            extraMessages.tryEmit(SUBTASKS_BLOCK_DELETE)
            return false
        }
        if (workspace.value.task(id)?.let(::stepsOnTheirWay) == true) return false
        write(Intent.Delete(id))
        return true
    }

    /** The server would refuse to finish or delete a task whose steps it has yet to make. Says so. */
    private fun stepsOnTheirWay(task: Task): Boolean = awaitsSteps(task, workspace.value).also { if (it) extraMessages.tryEmit(STEPS_ON_THEIR_WAY) }

    fun hasSubtasks(id: String) = workspace.value.tasks.any { it.parent_id == id }

    suspend fun create(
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
    ): String? {
        ensureLoaded()
        val planned = planningChanges(PlanningDraft(), planning, workspace.value.tags)
        if (repeat != null) {
            // A repeat is a series (`duty.create`), starting at the first occurrence; the worker makes each task when it is due.
            // With no date the series starts today (or at the next matching day, which the rule decides).
            val s = dutySchedule(repeat, due ?: Clock.today(), dueTime, Clock.zone)
            val series = Intent.CreateDuty(
                mintId("d"), title, notes, if (plan) TaskType.PLAN else TaskType.ACTION, projectId, DutyCatchUp.NEXT, s.rrule, s.dtstart, s.timezone, kickoffNote,
                planned.priority, planned.setEstimate, planned.estimateMinutes, planned.tagIdsFor(emptyList()),
                steps.trimmed().ifEmpty { null }, leadDays.takeIf { it > 0 },
            )
            write(*(planned.creates + series).toTypedArray())
            return null
        }
        val id = mintId("t")
        val schedule = due?.let { dueSchedule(it, dueTime, Clock.zone) }
        val openJson = availableFrom?.let { day ->
            temporalPointFor(day, null, Clock.zone, Clock.now()).toWireJson()
        }
        write(
            Intent.Create(
                taskId = id,
                title = title,
                notes = notes,
                taskType = if (plan) TaskType.PLAN else TaskType.ACTION,
                kickoffNote = kickoffNote,
                projectId = projectId,
                dueDate = schedule?.dueDate,
                dueAllDay = schedule?.allDay,
                availableFrom = openJson,
                waitingOn = waitingOn.distinct(),
            ),
            *planned.taskIntents(id).toTypedArray(),
        )
        return id
    }

    /** Rewrites a series' template for the occurrences still to come (`duty.content.set`). */
    suspend fun editSeries(id: String, initial: SeriesDraft, draft: SeriesDraft) {
        ensureLoaded()
        val ws = workspace.value
        ws.duty(id)?.let { write(*buildSeriesIntents(it, initial, draft, ws.tags).toTypedArray()) }
    }

    /** Gives a series other steps, and nothing else. False when it has ended or is gone. */
    suspend fun setSeriesSteps(id: String, steps: List<DutyStep>): Boolean {
        ensureLoaded()
        val duty = workspace.value.duty(id)?.takeIf { !it.isEnded } ?: return false
        write(Intent.SetDutyContent(id, duty.title, duty.notes, duty.task_type, duty.catch_up, steps = steps))
        return true
    }

    /** Makes a tag, or renames [id]. A name another tag has is refused here, as the server would. */
    suspend fun saveTag(id: String?, title: String) {
        ensureLoaded()
        val problem = tagTitleProblem(title, workspace.value.tags, except = id)
        when {
            problem != null -> extraMessages.tryEmit(problem)
            id == null -> write(Intent.CreateTag(mintId("g"), title))
            workspace.value.tag(id) != null -> write(Intent.RenameTag(id, title))
        }
    }

    /** Deletes a tag, which takes it off every task and series that carries it. */
    suspend fun deleteTag(id: String) {
        ensureLoaded()
        if (workspace.value.tag(id) != null) write(Intent.DeleteTag(id))
    }

    // ---------- Saved filters ----------

    /** Saves a filter last in the list. The caller mints [id], so it can open it. */
    suspend fun createFilter(id: String, title: String, query: TaskQuery) {
        ensureLoaded()
        val places = workspace.value.filters.map { it.position }
        // Without a place it follows the others that have none, which come after the rest.
        val position = if (null in places) null else (places.filterNotNull().maxOrNull() ?: 0.0) + 1
        write(Intent.CreateFilter(id, title, position, query))
    }

    /** Changes what a filter is called or asks. False when it was deleted on another device meanwhile. */
    suspend fun editFilter(id: String, title: String? = null, query: TaskQuery? = null): Boolean {
        ensureLoaded()
        val filter = workspace.value.filter(id) ?: return false
        // The command carries the query too, so one that can't be read can't be sent back.
        if (query == null && !filter.isReadable) return true
        write(Intent.EditFilter(id, title = title, query = query))
        return true
    }

    /** Moves a filter one place up (-1) or down (1). */
    suspend fun moveFilter(id: String, by: Int) = moves.withLock {
        val places = workspace.value.savedFilters.placesFor(id, by) ?: return@withLock
        write(*places.map { Intent.EditFilter(it.id, position = it.position, after = it.after) }.toTypedArray())
    }

    suspend fun deleteFilter(id: String) {
        ensureLoaded()
        if (workspace.value.filter(id) != null) write(Intent.DeleteFilter(id))
    }

    /** Queues minimal guarded commands for every changed task field and link. */
    suspend fun editTask(task: Task, initial: TaskEditDraft, draft: TaskEditDraft) {
        val intents = buildEditIntents(task, initial, draft, Clock.zone, Clock.now(), engine.workspace.value.links, engine.workspace.value.tags)
        // A move has to name every step, and the server is about to make some. The rest of the edit is saved.
        val held = intents.any { it is Intent.SetProject } && stepsOnTheirWay(task)
        val sent = if (held) intents.filterNot { it is Intent.SetProject } else intents
        if (sent.isNotEmpty()) write(*sent.toTypedArray())
    }

    /** Pauses, resumes or ends a series. Ending is final. */
    suspend fun setSeriesStatus(id: String, status: DutyStatus) = write(Intent.SetDutyStatus(id, status))

    /**
     * Moves a series so that nothing before [notBefore] is made; [next] names the occurrence when it is known, as it is
     * when a skip is taken back. [from] is the one that was next on screen: if the series has moved on, nothing happens.
     */
    suspend fun setSeriesNext(id: String, from: String?, notBefore: String, next: String? = null) = moves.withLock {
        ensureLoaded()
        val duty = workspace.value.duty(id) ?: return@withLock
        if (!duty.isEnded && duty.next_occurrence_at == from) write(Intent.SetDutyNext(id, notBefore, next))
    }

    /** Makes the task of the occurrence at [occurrenceAt] now, if it is still the series' next one. */
    suspend fun startSeriesEarly(id: String, occurrenceAt: String) = moves.withLock {
        ensureLoaded()
        val duty = workspace.value.duty(id) ?: return@withLock
        if (duty.status == DutyStatus.ACTIVE && duty.next_occurrence_at == occurrenceAt) write(Intent.StartDuty(id, mintId("t"), occurrenceAt))
    }

    /**
     * Lets go of the task a series already made, without touching the series. With [finish], what was done is kept: the
     * steps left open go, and the task is done. Otherwise it is deleted with its steps, and that one is not made again.
     */
    suspend fun skipOccurrence(id: String, finish: Boolean) = moves.withLock {
        ensureLoaded()
        val tasks = workspace.value.tasks
        val task = tasks.find { it.id == id && it.status == TaskStatus.PENDING } ?: return@withLock
        if (stepsOnTheirWay(task)) return@withLock
        write(*(if (finish) finishIntents(task, tasks) else dropIntents(task, tasks)).toTypedArray())
    }

    /** Brings back an archived project with everything in it. A second tap finds it open already and does nothing. */
    suspend fun reopenProject(id: String) {
        if (workspace.value.project(id)?.isActive == false) write(Intent.SetProjectStatus(id, ProjectStatus.ACTIVE))
    }

    // ---------- Projects and subtasks ----------

    /** Creates a project last among its siblings. The caller mints [id], so it can file a task there at once. */
    suspend fun createProject(id: String, title: String, parentId: String?) = write(Intent.CreateProject(id, title, parentId))

    /** Renames and moves a project; what is unchanged is not sent. A moved one goes last in its new place. */
    suspend fun updateProject(id: String, title: String, parentId: String?, wasTitle: String, wasParentId: String?) {
        val intents = listOfNotNull(
            Intent.RenameProject(id, title).takeIf { title != wasTitle },
            Intent.SetProjectParent(id, parentId, null).takeIf { parentId != wasParentId },
        )
        if (intents.isNotEmpty()) write(*intents.toTypedArray())
    }

    suspend fun archiveProject(id: String) {
        if (workspace.value.project(id)?.isActive == true) write(Intent.SetProjectStatus(id, ProjectStatus.ARCHIVED))
    }

    /** Deletes a project without subprojects; its tasks and routines stay, with no project. */
    suspend fun deleteProject(id: String) {
        if (workspace.value.tasks.any { it.project_id == id && stepsOnTheirWay(it) }) return
        if (workspace.value.projects.none { it.parent_id == id }) write(Intent.DeleteProject(id))
    }

    /** Each move is worked out from the order the one before left, so two quick taps move two places. */
    private val moves = Mutex()

    /** Moves a project one place up (-1) or down (1) among the siblings listed beside it. */
    suspend fun moveProject(id: String, by: Int) = moves.withLock {
        val ws = workspace.value
        val project = ws.project(id) ?: return@withLock
        place(ws.projectSiblings(project).map { it.id to it.position }, id, by) { Intent.SetProjectParent(it.id, project.parent_id, it.position, it.after) }
    }

    /** Moves a subtask one place up (-1) or down (1). */
    suspend fun moveSubtask(id: String, by: Int) = moves.withLock {
        val ws = workspace.value
        val parentId = ws.task(id)?.parent_id ?: return@withLock
        place(ws.children(parentId).map { it.id to it.position }, id, by) { Intent.SetParent(it.id, parentId, it.position, it.after) }
    }

    private suspend fun place(ordered: List<Pair<String, Double?>>, id: String, by: Int, intent: (PositionWrite) -> Intent) {
        val to = ordered.indexOfFirst { it.first == id } + by
        if (to !in ordered.indices) return
        write(*placeAt(ordered.filterNot { it.first == id }, id, to).map(intent).toTypedArray())
    }

    /** Adds a subtask at the end, in its parent's project. One without a position sorts last, oldest first. */
    suspend fun addSubtask(parentId: String, title: String) {
        write(Intent.Create(mintId("t"), title, null, TaskType.ACTION, parentId = parentId))
    }

    /** Makes a subtask a task of its own, in the same project. */
    suspend fun detachSubtask(id: String) {
        if (workspace.value.task(id)?.parent_id != null) write(Intent.SetParent(id, null, null))
    }

    /** Put the refused changes the person was shown ([seen]) back at the end of the queue as new commands, or only [parts] of one, and send them. */
    suspend fun retryNeedsAttention(seen: List<RetainedOp>, parts: Map<Long, Set<EditPart>>) {
        ensureLoaded()
        engine.retryRetained(seen.map { it.id }, parts)
        syncAndSetAlarms()
    }

    /** Try one refused change again, or only [parts] of it. */
    suspend fun retryRefused(id: Long, parts: Set<EditPart>?) {
        ensureLoaded()
        engine.retryRetained(id, parts)
        syncAndSetAlarms()
    }

    /** Give up one refused change, and what only makes sense with it. */
    suspend fun discardRefused(id: Long) {
        ensureLoaded()
        engine.discardRetained(id)
    }

    /** Forget the refused changes the person was shown ([seen]); anything refused since stays. */
    suspend fun discardNeedsAttention(seen: List<RetainedOp>) {
        engine.discardRetained(seen.map { it.id })
    }

    companion object {
        private const val SAMPLE_SOURCE = "sample"

        /** Same wording as the PWA and the worker. */
        const val SUBTASKS_BLOCK_DELETE = "This task has subtasks; delete or detach them first."
        const val OPEN_SUBTASKS_BLOCK_COMPLETE = "Complete the open subtasks first."

        @Volatile private var instance: Repository? = null

        fun get(context: Context): Repository = instance ?: synchronized(this) {
            instance ?: Repository(context.applicationContext).also { instance = it }
        }
    }
}

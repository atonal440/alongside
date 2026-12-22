package com.atonal440.alongside.data.sync

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskLink
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.writeTagIds
import com.atonal440.alongside.domain.tagTitleKey
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/**
 * A command the server has not confirmed. [base] is the revision of the written identity the
 * command was made against (null: it must not exist yet), [sent] the exact envelope once a send
 * was attempted, so a retry after a lost response replays the same payload under the same
 * [commandId] and the server answers from its receipt instead of applying it twice.
 */
@Serializable
data class QueuedOp(
    val id: Long,
    val commandId: String,
    val intent: Intent,
    val base: Long?,
    val createdAt: String,
    val sent: JsonObject? = null,
    val attempts: Int = 0,
)

/** Why a command left the queue without being applied. */
@Serializable
sealed interface RetainedReason {
    val message: String

    /** The server refused it for good (4xx other than auth, rate limit and upgrade). */
    @Serializable @SerialName("rejected")
    data class Rejected(val status: Int, override val message: String) : RetainedReason

    /** Someone wrote the identity since this was made; [currentRevision] is what the server holds now. */
    @Serializable @SerialName("conflict")
    data class Conflict(val status: Int, override val message: String, val currentRevision: Long?) : RetainedReason

    /** Not sent because the create it depends on was refused. */
    @Serializable @SerialName("dependency")
    data class Dependency(val dependsOn: String, override val message: String) : RetainedReason
}

/** A refused command kept so the person's intent is not lost: retried as a new command, or discarded. */
@Serializable
data class RetainedOp(val id: Long, val op: QueuedOp, val reason: RetainedReason)

/**
 * Everything the phone must not lose, in one file so a change of state is one atomic write: the
 * ordered queue, the commands the server applied that the canonical copy has not absorbed yet
 * ([landed]) and the refused ones. [source] is the server it belongs to.
 */
@Serializable
data class SyncState(
    val source: String = "",
    val nextId: Long = 1,
    val queue: List<QueuedOp> = emptyList(),
    val landed: List<QueuedOp> = emptyList(),
    /**
     * The canonical cursor when the first [landed] command landed. The canonical file and this state
     * are separate writes, so after a crash between them the file may already include the landed
     * commands; a stored cursor beyond this one proves a pull has absorbed them.
     */
    val landedAt: SyncCursor? = null,
    val retained: List<RetainedOp> = emptyList(),
    val syncedAtMillis: Long? = null,
)

/**
 * The revision a new command should be guarded against: the canonical revision of the identity
 * (live or tombstone, null if never seen) advanced by each command ahead of it that writes it.
 * Every write advances an identity by exactly one and a create starts it at 1, so a later command
 * stays valid after the earlier ones flush; if another device wrote in between, the server sees a
 * different revision and reports a conflict, which is the point. [ahead] is the commands the
 * canonical copy does not reflect yet: landed, then queued.
 */
fun predictBase(canonical: CanonicalWorkspace?, ahead: List<QueuedOp>, identity: String): Long? {
    var revision = canonical?.revision(identity)
    for (op in ahead) if (identity in op.intent.writes) revision = (revision ?: 0) + 1
    return revision
}

/** [intent] as it is queued: a tag's deletion lists every task and duty that carries it, at the revision each will have. */
fun readyToQueue(intent: Intent, canonical: CanonicalWorkspace?, ahead: List<QueuedOp>): Intent {
    if (intent !is Intent.DeleteTag) return intent
    val ws = overlay(canonical?.view, ahead, null).workspace
    fun row(entity: String, id: String) = AffectedRow(entity, id, predictBase(canonical, ahead, identity(entity, id)) ?: 0)
    return intent.copy(affected = ws.tasks.filter { intent.taskId in it.tagIds }.map { row("task", it.id) } +
        ws.duties.filter { intent.taskId in it.tagIds }.map { row("duty", it.id) })
}

enum class SkipReason { TaskMissing, TaskExists, Invalid }

/** The canonical workspace with the ordered queue replayed on top, plus what became of each op. */
class OverlayView(val workspace: Workspace, val outcomes: List<SkipReason?>)

/**
 * What the screen shows: pure and total. The canonical copy and queue are never mutated, and an
 * op that no longer applies (task gone, duplicate create, a delete the worker would refuse) is
 * reported in [OverlayView.outcomes] and skipped while later ops still run. That the op stays
 * queued is the point: the server decides, and a refusal is retained for review.
 */
fun overlay(base: CanonicalView?, ops: List<QueuedOp>, syncedAtMillis: Long?): OverlayView {
    if (ops.isEmpty()) {
        return OverlayView(
            Workspace(base?.tasks.orEmpty(), base?.projects.orEmpty(), base?.links.orEmpty(), syncedAtMillis, base?.duties.orEmpty(), base?.tags.orEmpty()),
            emptyList(),
        )
    }
    val tasks = LinkedHashMap<String, Task>()
    base?.tasks?.forEach { tasks[it.id] = it }
    val links = LinkedHashMap<String, TaskLink>()
    base?.links?.forEach { links[linkKey(it.from_task_id, it.to_task_id, it.link_type)] = it }

    val duties = LinkedHashMap<String, Duty>()
    base?.duties?.forEach { duties[it.id] = it }
    val tags = LinkedHashMap<String, Tag>()
    base?.tags?.forEach { tags[it.id] = it }

    fun hasSubtasks(id: String) = tasks.values.any { it.parent_id == id }
    fun hasOpenSubtasks(id: String) = tasks.values.any { it.parent_id == id && it.status == com.atonal440.alongside.data.TaskStatus.PENDING }

    val outcomes = ops.map { op ->
        val intent = op.intent
        val at = op.createdAt
        when (intent) {
            is Intent.Create -> {
                if (intent.taskId in tasks) return@map SkipReason.TaskExists
                tasks[intent.taskId] = Task(
                    id = intent.taskId,
                    title = intent.title,
                    notes = intent.notes,
                    task_type = intent.taskType,
                    kickoff_note = intent.kickoffNote,
                    project_id = intent.projectId,
                    due_date = intent.dueDate,
                    due_all_day = intent.dueAllDay,
                    available_from = intent.availableFrom,
                    created_at = at,
                    updated_at = at,
                )
                for (blockerId in intent.waitingOn.distinct()) {
                    if (blockerId in tasks && blockerId != intent.taskId) {
                        links[linkKey(blockerId, intent.taskId, com.atonal440.alongside.data.LinkType.BLOCKS)] =
                            TaskLink(blockerId, intent.taskId, com.atonal440.alongside.data.LinkType.BLOCKS)
                    }
                }
                null
            }
            is Intent.CreateDuty -> {
                if (intent.taskId in duties) return@map SkipReason.TaskExists
                // The first occurrence is not a task until the worker makes it, so only the series shows (in Routines).
                duties[intent.taskId] = Duty(
                    id = intent.taskId, title = intent.title, notes = intent.notes, kickoff_note = intent.kickoffNote,
                    task_type = intent.taskType, project_id = intent.projectId, rrule = intent.rrule, dtstart = intent.dtstart, timezone = intent.timezone,
                    catch_up = intent.catchUp, next_occurrence_at = intent.dtstart, created_at = at, updated_at = at,
                    priority = intent.priority ?: Priority.NONE, estimate_minutes = intent.estimateMinutes, tag_ids = writeTagIds(intent.tagIds.orEmpty()),
                )
                null
            }
            is Intent.SetDutyContent -> {
                val duty = duties[intent.taskId] ?: return@map SkipReason.TaskMissing
                duties[intent.taskId] = duty.copy(
                    title = intent.title, notes = intent.notes, task_type = intent.taskType, catch_up = intent.catchUp, updated_at = at,
                    priority = intent.priority ?: duty.priority,
                    estimate_minutes = if (intent.setEstimate) intent.estimateMinutes else duty.estimate_minutes,
                    tag_ids = intent.tagIds?.let(::writeTagIds) ?: duty.tag_ids,
                )
                null
            }
            is Intent.SetDutyStatus -> {
                val duty = duties[intent.taskId] ?: return@map SkipReason.TaskMissing
                // The worker refuses to change an ended series or to set the status it already has.
                if (duty.isEnded || duty.status == intent.status) return@map SkipReason.Invalid
                duties[intent.taskId] = duty.copy(
                    status = intent.status,
                    next_occurrence_at = if (intent.status == com.atonal440.alongside.data.DutyStatus.ENDED) null else duty.next_occurrence_at,
                    updated_at = at,
                )
                null
            }
            is Intent.CreateTag -> {
                if (intent.taskId in tags) return@map SkipReason.TaskExists
                // Two devices may each have made this tag. It still shows, so what carries it has a name until they are merged.
                tags[intent.taskId] = Tag(intent.taskId, intent.title, created_at = at, updated_at = at)
                null
            }
            is Intent.RenameTag -> {
                val tag = tags[intent.taskId] ?: return@map SkipReason.TaskMissing
                if (tags.values.any { it.id != tag.id && tagTitleKey(it.title) == tagTitleKey(intent.title) }) return@map SkipReason.Invalid
                tags[tag.id] = tag.copy(title = intent.title, updated_at = at)
                null
            }
            is Intent.DeleteTag -> {
                val id = intent.taskId
                tags.remove(id) ?: return@map SkipReason.TaskMissing
                tasks.replaceAll { _, task -> if (id in task.tagIds) task.copy(tag_ids = writeTagIds(task.tagIds - id)) else task }
                duties.replaceAll { _, duty -> if (id in duty.tagIds) duty.copy(tag_ids = writeTagIds(duty.tagIds - id)) else duty }
                null
            }
            is Intent.Delete -> {
                if (intent.taskId !in tasks) return@map SkipReason.TaskMissing
                if (hasSubtasks(intent.taskId)) return@map SkipReason.Invalid
                tasks.remove(intent.taskId)
                links.values.removeAll { it.from_task_id == intent.taskId || it.to_task_id == intent.taskId }
                null
            }
            is Intent.AddLink -> {
                if (intent.canonicalFrom == intent.canonicalTo) return@map SkipReason.Invalid
                if (intent.canonicalFrom !in tasks || intent.canonicalTo !in tasks) return@map SkipReason.TaskMissing
                val key = linkKey(intent.canonicalFrom, intent.canonicalTo, intent.linkType)
                val reversed = linkKey(intent.canonicalTo, intent.canonicalFrom, intent.linkType)
                // The worker refuses a link that is already there, in either direction for a `related` one.
                if (key in links || (intent.linkType == com.atonal440.alongside.data.LinkType.RELATED && reversed in links)) return@map SkipReason.Invalid
                links[key] =
                    TaskLink(intent.canonicalFrom, intent.canonicalTo, intent.linkType)
                null
            }
            is Intent.RemoveLink -> {
                val key = linkKey(intent.fromId, intent.toId, intent.linkType)
                if (key !in links) return@map SkipReason.Invalid
                links.remove(key)
                null
            }
            else -> {
                val task = tasks[intent.taskId] ?: return@map SkipReason.TaskMissing
                if (intent is Intent.Complete && hasOpenSubtasks(intent.taskId)) return@map SkipReason.Invalid
                tasks[intent.taskId] = intent.apply(task, at)
                null
            }
        }
    }
    return OverlayView(Workspace(tasks.values.toList(), base?.projects.orEmpty(), links.values.toList(), syncedAtMillis, duties.values.toList(), tags.values.toList()), outcomes)
}

package com.atonal440.alongside.domain

import androidx.compose.runtime.Immutable
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.TaskType
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.DutyCatchUp
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.sync.Intent
import com.atonal440.alongside.data.sync.mintId

/** Priority, estimate and tags: how they are written, typed and edited. Tasks and routines share all of it, as in the PWA's `domain/planning.ts`. */

val Priority.label: String
    get() = when (this) {
        Priority.NONE -> "None"
        Priority.LOW -> "Low"
        Priority.NORMAL -> "Normal"
        Priority.HIGH -> "High"
        Priority.URGENT -> "Urgent"
    }

/** Whether a list row says it. An unset or normal priority is not worth the space. */
val Priority.standsOut get() = this != Priority.NONE && this != Priority.NORMAL

/** "45m", "2h" or "1h 30m". */
fun formatEstimate(minutes: Int): String {
    val hours = minutes / 60
    val rest = minutes % 60
    return listOfNotNull("${hours}h".takeIf { hours > 0 }, "${rest}m".takeIf { rest > 0 || hours == 0 }).joinToString(" ")
}

/** An estimate as typed in a form: what quick-add takes after `~`, or a bare number of minutes. Null when it can't be read. */
fun parseEstimate(typed: String): Int? {
    val text = typed.trim()
    val read = QuickAddMarks.read("~" + if (text.isNotEmpty() && text.all { it in '0'..'9' }) "${text}m" else text, emptyList(), emptyList())
    return read.estimateMinutes?.takeIf { read.rest.isEmpty() }
}

/** The three fields as a form holds them while they are edited. */
@Immutable
data class PlanningDraft(
    val priority: Priority = Priority.NONE,
    val estimate: String = "",
    val tagIds: List<String> = emptyList(),
    /** Names to make into tags when the form is saved. */
    val newTags: List<String> = emptyList(),
    /** Text in the tag box that has not been added yet. It counts when the form is saved. */
    val tagText: String = "",
    /** What the picked tags are called, by id: the sync engine can swap a tag made offline for the server's of that name. */
    val titles: Map<String, String> = emptyMap(),
) {
    val estimateMinutes: Int? get() = parseEstimate(estimate)
    val estimateError: String?
        get() = if (estimate.isBlank() || estimateMinutes != null) null else "Write a time such as 45m, 2h or 1h 30m, up to ${QuickAddMarks.ESTIMATE_MAX_MINUTES / 60} hours."
    val tagError: String?
        get() {
            val name = typedTagTitle(tagText)
            return if (name.isEmpty()) null else tagTitleProblem(name) ?: "At most ${QuickAddMarks.TASK_TAGS_MAX} tags.".takeIf { isFull }
        }
    val isValid get() = estimateError == null && tagError == null

    private val isFull get() = tagIds.size + newTags.size >= QuickAddMarks.TASK_TAGS_MAX

    fun isSameAs(other: PlanningDraft) = priority == other.priority && estimateMinutes == other.estimateMinutes && estimateError == other.estimateError &&
        tagIds.toSet() == other.tagIds.toSet() && newTags == other.newTags && typedTagTitle(tagText) == typedTagTitle(other.tagText)

    fun toggleTag(tag: Tag) = when {
        tag.id in tagIds -> copy(tagIds = tagIds - tag.id)
        isFull -> this
        else -> withTag(tag)
    }

    private fun withTag(tag: Tag) = copy(tagIds = tagIds + tag.id, titles = titles + (tag.id to tag.title))

    /** With each picked tag that is gone replaced by the tag that now has its name, if there is one. */
    fun matchedTo(tags: List<Tag>): PlanningDraft {
        val known = tags.mapTo(HashSet()) { it.id }
        if (tagIds.all { it in known }) return this
        val byName = tags.associateBy { tagTitleKey(it.title) }
        return copy(tagIds = tagIds.map { id -> if (id in known) id else titles[id]?.let { byName[tagTitleKey(it)]?.id } ?: id }.distinct())
    }

    /** Moves the typed name into the picked tags: the tag of that name in [tags], or a new one. Unchanged when it can't be added. */
    fun addTyped(tags: List<Tag>): PlanningDraft {
        val name = typedTagTitle(tagText)
        if (name.isEmpty()) return copy(tagText = "")
        val key = tagTitleKey(name)
        val existing = tags.find { tagTitleKey(it.title) == key }
        return when {
            (if (existing != null) existing.id in tagIds else newTags.any { tagTitleKey(it) == key }) -> copy(tagText = "")
            tagError != null -> this
            existing != null -> withTag(existing).copy(tagText = "")
            else -> copy(newTags = newTags + name, tagText = "")
        }
    }

    /** Adds what quick-add marks say; a mark that was not typed leaves its field alone. */
    fun withMarks(marks: QuickAddMarks.Marks, tags: List<Tag>): PlanningDraft {
        val marked = copy(
            priority = Priority.entries.find { it.wireValue == marks.priority } ?: priority,
            estimate = marks.estimateMinutes?.let(::formatEstimate) ?: estimate,
        )
        val names = tags.filter { it.id in marks.tagIds }.map { it.title } + marks.newTags
        var draft = marked
        for (name in names) {
            draft = draft.copy(tagText = name).addTyped(tags)
            // No room for it: it stays in the tag box, where [tagError] says why.
            if (draft.tagText.isNotEmpty()) return draft
        }
        return draft.copy(tagText = tagText)
    }

    companion object {
        private fun of(priority: Priority, estimateMinutes: Int?, tagIds: List<String>, ws: Workspace) =
            PlanningDraft(priority, estimateMinutes?.let(::formatEstimate).orEmpty(), tagIds, titles = ws.tagsOf(tagIds).associate { it.id to it.title })
        fun from(task: Task, ws: Workspace) = of(task.priority, task.estimate_minutes, task.tagIds, ws)
        fun from(duty: Duty, ws: Workspace) = of(duty.priority, duty.estimate_minutes, duty.tagIds, ws)
    }
}

/** What a form changed since it was opened. Tags are put on and taken off, so one another device added meanwhile stays. */
class PlanningChanges(initial: PlanningDraft, draft: PlanningDraft, tags: List<Tag>, mint: () -> String) {
    /** Null when left alone. */
    val priority: Priority? = draft.priority.takeIf { it != initial.priority }
    val setEstimate: Boolean = draft.estimateError == null && draft.estimateMinutes != initial.estimateMinutes
    val estimateMinutes: Int? = draft.estimateMinutes
    /** Tags to make first. */
    val creates: List<Intent.CreateTag>
    val add: List<String>
    val remove: List<String>

    init {
        val before = initial.matchedTo(tags).tagIds
        val picked = draft.matchedTo(tags).addTyped(tags)
        val made = mutableListOf<Intent.CreateTag>()
        // A sync may have brought a tag of the same name since it was typed.
        val named = picked.newTags.map { name ->
            tags.find { tagTitleKey(it.title) == tagTitleKey(name) }?.id ?: Intent.CreateTag(mint(), name).also { made += it }.taskId
        }
        // A tag deleted while the form was open can't be put on any more.
        val stillThere = picked.tagIds.filter { id -> id in before || tags.any { it.id == id } }
        creates = made
        add = (stillThere + named - before.toSet()).distinct()
        remove = before - picked.tagIds.toSet() - named.toSet()
    }

    fun taskIntents(taskId: String): List<Intent> = buildList {
        priority?.let { add(Intent.SetPriority(taskId, it)) }
        if (setEstimate) add(Intent.SetEstimate(taskId, estimateMinutes))
        addAll(creates)
        if (add.isNotEmpty() || remove.isNotEmpty()) add(Intent.SetTags(taskId, this@PlanningChanges.add, this@PlanningChanges.remove))
    }

    /** The whole list for a row that carries [current], or null when no tag changed. */
    fun tagIdsFor(current: List<String>): List<String>? =
        if (add.isEmpty() && remove.isEmpty()) null else (current - remove.toSet() + add).distinct()
}

private fun mintTag() = mintId("g")

fun planningChanges(initial: PlanningDraft, draft: PlanningDraft, tags: List<Tag>, mint: () -> String = ::mintTag) = PlanningChanges(initial, draft, tags, mint)

/** A routine's template as its sheet holds it. */
@Immutable
data class SeriesDraft(val title: String, val notes: String, val plan: Boolean, val catchUpAll: Boolean, val planning: PlanningDraft, val steps: List<DutyStep> = emptyList(), val leadDays: Int = 0) {
    companion object {
        fun from(duty: Duty, ws: Workspace) = SeriesDraft(duty.title, duty.notes.orEmpty(), duty.task_type == TaskType.PLAN, duty.catch_up == DutyCatchUp.ALL, PlanningDraft.from(duty, ws), duty.stepList, duty.lead_days)
    }
}

fun List<DutyStep>.trimmed() = map { it.copy(title = it.title.trim()) }

/** Rewrites the template of [duty], the routine as it is now, with what changed between [initial] and [draft]. */
fun buildSeriesIntents(duty: Duty, initial: SeriesDraft, draft: SeriesDraft, tags: List<Tag>, mint: () -> String = ::mintTag): List<Intent> {
    // The command sets these four together, so the ones left alone go as they are now, not as they were when the sheet opened.
    val title = if (draft.title.trim() == initial.title.trim()) duty.title else draft.title.trim()
    val notes = if (draft.notes.trim() == initial.notes.trim()) duty.notes else draft.notes.trim().takeIf { it.isNotEmpty() }
    val taskType = if (draft.plan == initial.plan) duty.task_type else if (draft.plan) TaskType.PLAN else TaskType.ACTION
    val catchUp = if (draft.catchUpAll == initial.catchUpAll) duty.catch_up else if (draft.catchUpAll) DutyCatchUp.ALL else DutyCatchUp.NEXT
    val planning = PlanningChanges(initial.planning, draft.planning, tags, mint)
    return planning.creates + Intent.SetDutyContent(
        taskId = duty.id,
        title = title,
        notes = notes,
        taskType = taskType,
        catchUp = catchUp,
        priority = planning.priority,
        setEstimate = planning.setEstimate,
        estimateMinutes = planning.estimateMinutes.takeIf { planning.setEstimate },
        tagIds = planning.tagIdsFor(duty.tagIds),
        steps = draft.steps.trimmed().takeIf { it != initial.steps },
        leadDays = draft.leadDays.takeIf { it != initial.leadDays },
    )
}

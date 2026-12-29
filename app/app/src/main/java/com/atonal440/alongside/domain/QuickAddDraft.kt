package com.atonal440.alongside.domain

import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.TaskLimits
import com.atonal440.alongside.data.ai.ModelFields
import java.time.LocalDate
import java.time.LocalTime

/**
 * Editable state for the single-sheet quick-add composer. Pure and immutable so parser/model merge
 * rules and length validation stay testable off-device.
 */
data class QuickAddDraft(
    val title: String = "",
    val notes: String = "",
    val plan: Boolean = false,
    val date: LocalDate? = null,
    val time: LocalTime? = null,
    /** iCalendar RRULE body from QuickAddParser (saved via duty.create). */
    val recurrence: String? = null,
    /** True when the date, time, or repeat came from a vague phrase ("morning", "next week"). */
    val approx: Boolean = false,
    val projectId: String? = null,
    val kickoff: String = "",
    val availableFrom: LocalDate? = null,
    val waitingOn: List<String> = emptyList(),
    val planning: PlanningDraft = PlanningDraft(),
    /** The notes made from something shared from another app, null for any other task. They are never replaced, only added to. */
    val sharedNotes: String? = null,
    /** For a repeat: what every occurrence starts with, and how many days early it shows up. */
    val steps: List<DutyStep> = emptyList(),
    val leadDays: Int = 0,
    /** The day of the task this repeat is made from. That one stays, so the repeat starts later. */
    val repeatAfter: LocalDate? = null,
) {
    val stepsProblem get() = if (recurrence == null) null else stepsProblem(steps, leadDays, recurrence)
    /** The repeat would make another one of the task it is made from. */
    val repeatsItself get() = repeatAfter != null && recurrence != null && !(date ?: Clock.today()).isAfter(repeatAfter)
    val titleTooLong get() = title.trim().length > TaskLimits.TITLE_MAX
    val notesTooLong get() = notes.trim().length > TaskLimits.NOTES_MAX
    val kickoffTooLong get() = kickoff.trim().length > TaskLimits.KICKOFF_MAX
    val canSave get() = title.isNotBlank() && !titleTooLong && !notesTooLong && !kickoffTooLong && planning.isValid && stepsProblem == null

    /** Fills in the project, priority, estimate and tags typed as marks ([QuickAddMarks]). */
    fun applyMarks(marks: QuickAddMarks.Marks, tags: List<Tag>): QuickAddDraft =
        copy(projectId = marks.projectId ?: projectId, planning = planning.withMarks(marks, tags))

    /** Applies the local parser's reading of a natural-language sentence. */
    fun applyParsed(parsed: QuickAddParser.Parsed): QuickAddDraft = copy(
        // "friday 2pm" says when, not what.
        title = parsed.rest.ifBlank { title },
        // A phrase about a repeat made from a task changes what it names; it doesn't turn it back into a task.
        date = countedFromTask(parsed) ?: parsed.date ?: date.takeIf { repeatAfter != null },
        time = parsed.time ?: time.takeIf { repeatAfter != null },
        recurrence = parsed.recurrence ?: recurrence.takeIf { repeatAfter != null },
        approx = parsed.approx,
    ).let {
        // A new name for something shared leaves the old one in the notes.
        if (sharedNotes != null && parsed.rest.isNotBlank() && !notesSay(title)) it.noting(title) else it
    }

    /** "Every 3 months" names no day, so the parser starts it today. A repeat made from a task counts from that task instead. */
    private fun countedFromTask(parsed: QuickAddParser.Parsed): LocalDate? {
        val today = Clock.today()
        if (repeatAfter == null || parsed.recurrence == null || (parsed.date != null && parsed.date !in today..today.plusDays(1))) return null
        return Rhythm.plainAfter(parsed.recurrence, repeatAfter)
    }

    /**
     * Merges the on-device model's title/notes/plan reading without clobbering any field the user
     * edited while the model was thinking.
     */
    fun applyModel(
        fields: ModelFields,
        titleAtStart: String,
        notesAtStart: String,
        planAtStart: Boolean,
    ): QuickAddDraft = copy(
        title = if (title == titleAtStart) fields.title else title,
        notes = if (notes == notesAtStart && sharedNotes == null && repeatAfter == null) fields.notes.orEmpty() else notes,
        plan = if (plan == planAtStart) fields.plan else plan,
    ).let { if (sharedNotes != null && notes == notesAtStart && fields.notes != null) it.noting(fields.notes) else it }

    /** Puts [text] above the shared notes. They are cut to fit only while nobody has edited them; after that the sheet says they are too long. */
    private fun noting(text: String): QuickAddDraft {
        val joined = "$text\n\n$notes".trim()
        return if (notes == sharedNotes) joined.fittingNotes().let { copy(notes = it, sharedNotes = it) } else copy(notes = joined)
    }

    /** Whether [text], which may be a title cut short with "…", is already in the notes. */
    private fun notesSay(text: String) = text.trim().removeSuffix("…") in notes.replace(Regex("""\s+"""), " ")

    fun withRhythm(rhythm: Rhythm): QuickAddDraft = copy(recurrence = rhythm.rrule, date = repeatAfter?.let(rhythm::after) ?: date, approx = false)

    fun withDate(day: LocalDate?): QuickAddDraft = copy(
        date = day,
        time = if (day == null && recurrence == null) null else time,
        approx = false,
    )

    fun withTime(at: LocalTime?): QuickAddDraft = copy(time = at, approx = false)

    fun clearSchedule(): QuickAddDraft = copy(date = null, time = null, recurrence = null, approx = false)

    fun toggleWaitingOn(id: String): QuickAddDraft =
        copy(waitingOn = if (id in waitingOn) waitingOn - id else waitingOn + id)
}

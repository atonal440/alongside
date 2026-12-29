package com.atonal440.alongside.domain

import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.writeSteps
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import kotlin.math.abs

/** The steps a series makes with each occurrence, and the days they fall on. The same rules as `shared/domain/dutySet.ts`. */

object StepLimits {
    const val STEPS_MAX = 50
    const val TITLE_MAX = 200
    const val NOTES_MAX = 2_000
    const val DAYS_MAX = 60
}

/** The day an occurrence falls on where the series lives. Without a zone that is its UTC date. */
fun occurrenceDay(duty: Duty, occurrenceAt: String): LocalDate? =
    parseInstant(occurrenceAt)?.atZone(duty.timezone?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneOffset.UTC)?.toLocalDate()

/** When an occurrence's task is due: at the occurrence, or on its last step's day if that is later. */
fun setDue(duty: Duty, occurrenceAt: String): DueSchedule {
    val last = duty.stepList.maxOfOrNull { it.dayOffset ?: 0 } ?: 0
    val day = if (last > 0) occurrenceDay(duty, occurrenceAt)?.plusDays(last.toLong()) else null
    return if (day == null) DueSchedule(occurrenceAt, allDay = duty.isAllDay) else DueSchedule("${day}T12:00:00Z", allDay = true)
}

/** Said when a task made early can't be finished or let go yet. */
const val STEPS_ON_THEIR_WAY = "Its steps are still on their way. Try again once this phone has synced."

/**
 * Whether [task]'s own steps are still to come: "Do it early" shows the task at once, and the server makes the steps with
 * it. Until then the series' cursor, which only the server moves, is before the task.
 */
fun awaitsSteps(task: Task, ws: Workspace): Boolean {
    val duty = ws.duty(task.duty_id) ?: return false
    val at = task.occurrence_at ?: return false
    return duty.steps != "[]" && (duty.last_spawned_at ?: "") < at
}

/** When an occurrence's task will be due, in words. */
fun setDueLabel(duty: Duty, occurrenceAt: String): String {
    val due = setDue(duty, occurrenceAt)
    val at = parseInstant(due.dueDate)
    return if (at == null || due.dueDate == occurrenceAt) occurrenceLabel(occurrenceAt, duty) else friendlyDay(dueDayOf(at, true), withDayNumber = true)
}

/** The day a task is due, null without a date. */
private fun Task.dueDay(zone: ZoneId): LocalDate? = parseInstant(due_date)?.let { dueDayOf(it, due_all_day != false, zone) }

/** Tasks as a series keeps its steps, counted from [day]. One too far from it, or with nothing to count from, gets no date. */
fun stepsFrom(tasks: List<Task>, day: LocalDate?, zone: ZoneId = Clock.zone): List<DutyStep> = tasks.map { task ->
    val offset = task.dueDay(zone)?.let { due -> day?.let { ChronoUnit.DAYS.between(it, due).toInt() } }
    DutyStep(task.title, task.notes, task.estimate_minutes, offset?.takeIf { abs(it) <= StepLimits.DAYS_MAX })
}

/**
 * The steps of a task its series made, as the series would keep them. Null when it has none, or they are the series' already,
 * or the server has yet to make the task: its own steps are not here until then, and would be lost.
 */
fun stepsForSeries(task: Task, ws: Workspace): Pair<Duty, List<DutyStep>>? {
    val duty = ws.duty(task.duty_id)?.takeIf { !it.isEnded } ?: return null
    if ((duty.last_spawned_at ?: return null) < (task.occurrence_at ?: return null)) return null
    val children = ws.children(task.id).ifEmpty { return null }
    val day = occurrenceDay(duty, task.occurrence_at) ?: return null
    val zone = duty.timezone?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: Clock.zone
    val steps = stepsFrom(children, day, zone)
    return if (writeSteps(steps) == duty.steps) null else duty to steps
}

/** What is wrong with a series' steps, if anything. [rrule] is its schedule. */
fun stepsProblem(steps: List<DutyStep>, leadDays: Int, rrule: String?): String? {
    if (steps.size > StepLimits.STEPS_MAX) return "A repeat can have up to ${StepLimits.STEPS_MAX} steps."
    for (step in steps) {
        if (step.title.isBlank()) return "Give every step a name, or remove it."
        if (step.title.trim().length > StepLimits.TITLE_MAX) return "Steps can be up to ${StepLimits.TITLE_MAX} characters."
        if ((step.notes?.length ?: 0) > StepLimits.NOTES_MAX) return "The notes on “${step.title}” are too long for a repeat, which keeps up to ${StepLimits.NOTES_MAX} characters."
    }
    val withinDay = rrule != null && Regex("FREQ=(HOURLY|MINUTELY)", RegexOption.IGNORE_CASE).containsMatchIn(rrule)
    return if (withinDay && (leadDays > 0 || steps.any { (it.dayOffset ?: 0) < 0 })) "A repeat within a day can't have anything on the days before." else null
}

private fun days(n: Int) = if (n == 1) "1 day" else "$n days"

/** "4 days before", "On the day", "No date". */
fun stepDayLabel(offset: Int?): String = when {
    offset == null -> "No date"
    offset == 0 -> "On the day"
    offset < 0 -> "${days(-offset)} before"
    else -> "${days(offset)} after"
}

/** When a set shows up and when it is due, or null when both are simply on the day. */
fun setSummary(steps: List<DutyStep>, leadDays: Int): String? {
    val needed = steps.maxOfOrNull { -(it.dayOffset ?: 0) }?.coerceAtLeast(0) ?: 0
    val last = steps.maxOfOrNull { it.dayOffset ?: 0 }?.coerceAtLeast(0) ?: 0
    val early = maxOf(needed, leadDays)
    if (early == 0 && last == 0) return null
    val shows = if (early == 0) "Shows up on the day." else "Shows up ${days(early)} before${if (needed > leadDays) ", in time for its first step" else ""}."
    return if (last == 0) shows else "$shows Due with its last step, ${days(last)} after."
}

/** The rhythms offered when a task is made to repeat. */
enum class Rhythm(val label: String, private val freq: String, private val unit: ChronoUnit, private val every: Int = 1) {
    DAY("Every day", "DAILY", ChronoUnit.DAYS),
    WEEK("Every week", "WEEKLY", ChronoUnit.WEEKS),
    TWO_WEEKS("Every 2 weeks", "WEEKLY", ChronoUnit.WEEKS, 2),
    MONTH("Every month", "MONTHLY", ChronoUnit.MONTHS),
    YEAR("Every year", "YEARLY", ChronoUnit.YEARS);

    val rrule get() = "FREQ=$freq" + if (every == 1) "" else ";INTERVAL=$every"

    /** The first day after [day] in step with it, and not before today: what is late already is not made up for. */
    fun after(day: LocalDate): LocalDate = nextInStep(day, unit, every) ?: Clock.today()

    companion object {
        /** For a rule that only counts, such as every three months: the first day after [day] in step with it. Null for any other. */
        fun plainAfter(rrule: String, day: LocalDate): LocalDate? {
            val (freq, every) = Regex("FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(?:;INTERVAL=(\\d+))?").matchEntire(rrule)?.destructured ?: return null
            val unit = entries.first { it.freq == freq }.unit
            return nextInStep(day, unit, every.ifEmpty { "1" }.toIntOrNull()?.coerceIn(1, 999) ?: return null)
        }

        /** The 31st waits for the next month that has one, as the rule does. */
        private fun nextInStep(day: LocalDate, unit: ChronoUnit, every: Int): LocalDate? =
            (1L..5_000L).asSequence().map { day.plus(it * every, unit) }
                .firstOrNull { it >= Clock.today() && (unit == ChronoUnit.DAYS || unit == ChronoUnit.WEEKS || it.dayOfMonth == day.dayOfMonth) }
    }
}

/** The quick-add sheet filled in to make [task] repeat from here on. The task itself stays as it is, so the series starts after it. */
fun repeatDraft(task: Task, ws: Workspace): QuickAddDraft {
    val at = parseInstant(task.due_date)
    val dated = task.dueDay(Clock.zone)
    val day = dated ?: Clock.today()
    return QuickAddDraft(
        title = task.title, notes = task.notes.orEmpty(), plan = task.isPlan, projectId = task.project_id, kickoff = task.kickoff_note.orEmpty(),
        time = at?.takeIf { task.due_all_day == false }?.atZone(Clock.zone)?.toLocalTime(),
        planning = PlanningDraft.from(task, ws), steps = stepsFrom(ws.children(task.id), dated), repeatAfter = day,
    ).withRhythm(Rhythm.WEEK)
}

package com.atonal440.alongside.domain

import androidx.compose.runtime.Immutable
import com.atonal440.alongside.data.Priority
import com.atonal440.alongside.data.Tag
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.Workspace
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/** The views a task can show up in. A task can be in several (a focused task is also ready). */
enum class Show(val label: String, val chip: Boolean) {
    Ready("Ready", true),
    Focus("Focus", true),
    DueSoon("Due soon", true),
    Waiting("Waiting", true),
    Napping("Napping", false),
    Someday("Someday", true),
    Done("Done", false),
}

enum class When(val label: String) { Overdue("Overdue"), ThisWeek("This week"), HasDeadline("Has a deadline"), NoDate("No date") }
enum class Kind(val label: String) { Actions("Actions"), Plans("Plans"), Repeating("Repeating"), HasSubtasks("Has subtasks") }
enum class Order(val label: String) { Soonest("Soonest"), Newest("Newest"), AtoZ("A to Z") }

/** Project filter key for tasks with no project. */
const val INBOX = "inbox"

@Immutable
data class Filters(
    val show: Set<Show> = setOf(Show.Ready),
    val whens: Set<When> = emptySet(),
    val projects: Set<String> = emptySet(),
    val kinds: Set<Kind> = emptySet(),
    val order: Order = Order.Soonest,
    val query: String = "",
    /** Any of these tags. */
    val tags: Set<String> = emptySet(),
    val priorities: Set<Priority> = emptySet(),
    /** Tasks without an estimate don't match. */
    val maxEstimateMinutes: Int? = null,
) {
    val narrowsPlanning get() = tags.isNotEmpty() || priorities.isNotEmpty() || maxEstimateMinutes != null

    /** Badge count on the filter button: refinements beyond the chip row. */
    val refinementCount get() = whens.size + projects.size + kinds.size + tags.size + priorities.size +
        (if (maxEstimateMinutes != null) 1 else 0) + (if (order != Order.Soonest) 1 else 0) +
        (if (show.size > 1 || show.any { !it.chip }) 1 else 0)

    val isPlainReady get() = show == setOf(Show.Ready) && whens.isEmpty() && projects.isEmpty() && kinds.isEmpty() && !narrowsPlanning && query.isBlank()

    fun cleared() = Filters(order = Order.Soonest)

    /** Without the tags [ws] does not have: a deleted tag would hide everything and has no chip to turn off. */
    fun knownIn(ws: Workspace): Filters = if (tags.all { ws.tag(it) != null }) this else copy(tags = tags.filterTo(mutableSetOf()) { ws.tag(it) != null })
}

/** Every unfinished task that carries a tag, whatever is holding it up. */
fun taggedWith(tagId: String) = Filters(show = setOf(Show.Ready, Show.Waiting, Show.Napping, Show.Someday), tags = setOf(tagId))

/** Everything the list and widgets need to know about one task, worked out once per frame. */
@Immutable
class TaskFacts(
    val task: Task,
    ws: Workspace,
    now: Instant,
    zone: ZoneId = Clock.zone,
    val today: LocalDate = now.atZone(zone).toLocalDate(),
    directlyBlockedIds: Set<String>? = null,
) {
    val subtasks = ws.children(task.id)
    val subtasksDone = subtasks.count { it.isDone }
    val tags: List<Tag> = ws.tagsOf(task)
    val target: Instant? = parseInstant(task.due_date)
    val targetAllDay = task.due_all_day ?: true

    val ownDeadlinePoint: TemporalPoint? = parseTemporalPoint(task.deadline)
    val ownOpensPoint: TemporalPoint? = parseTemporalPoint(task.available_from)
    val deadlinePoint: TemporalPoint?
    val deadline: Instant?
    val opensPoint: TemporalPoint?
    val opensAt: Instant?
    val deadlineInherited: Boolean
    val opensInherited: Boolean
    val isBlocked: Boolean
    val hasDoneAncestor: Boolean

    init {
        if (task.parent_id == null) {
            deadlinePoint = ownDeadlinePoint
            deadline = deadlinePoint?.deadlineBoundary()
            opensPoint = ownOpensPoint
            opensAt = opensPoint?.openingBoundary()
            deadlineInherited = false
            opensInherited = false
            hasDoneAncestor = false
            isBlocked = if (directlyBlockedIds != null) {
                task.id in directlyBlockedIds
            } else {
                ws.links.any { link ->
                    link.link_type == com.atonal440.alongside.data.LinkType.BLOCKS && link.to_task_id == task.id && ws.task(link.from_task_id)?.isDone == false
                }
            }
        } else {
            // The task and its ancestors, nearest first; loop-safe and depth-bounded like `chainOf` in shared/readiness.ts.
            val chain = buildList {
                add(task)
                val seen = mutableSetOf(task.id)
                var at = ws.task(task.parent_id)
                while (at != null && at.id !in seen && size <= 33) {
                    add(at)
                    seen += at.id
                    at = at.parent_id?.let(ws::task)
                }
            }
            // Hard date roles after inheritance, as `effectiveDates` in shared/readiness.ts: the earliest
            // deadline and the latest opening among the task and its ancestors. Ties go to the nearest.
            deadlinePoint = chain.mapNotNull { parseTemporalPoint(it.deadline) }.minByOrNull { it.deadlineBoundary() }
            deadline = deadlinePoint?.deadlineBoundary()
            opensPoint = chain.mapNotNull { parseTemporalPoint(it.available_from) }.maxByOrNull { it.openingBoundary() }
            opensAt = opensPoint?.openingBoundary()
            deadlineInherited = deadlinePoint != null &&
                (ownDeadlinePoint == null || (deadline != null && ownDeadlinePoint.deadlineBoundary() != deadline))
            opensInherited = opensPoint != null &&
                (ownOpensPoint == null || (opensAt != null && ownOpensPoint.openingBoundary() != opensAt))
            hasDoneAncestor = chain.drop(1).any { it.isDone }
            // An unfinished prerequisite of the task or any ancestor blocks it, as in shared/readiness.ts.
            isBlocked = chain.any { member ->
                if (directlyBlockedIds != null) {
                    member.id in directlyBlockedIds
                } else {
                    ws.links.any { link ->
                        link.link_type == com.atonal440.alongside.data.LinkType.BLOCKS && link.to_task_id == member.id && ws.task(link.from_task_id)?.isDone == false
                    }
                }
            }
        }
    }

    val deferUntil: Instant? = parseInstant(task.defer_until)

    val isDone = task.isDone
    val isSomeday = !isDone && task.defer_kind == com.atonal440.alongside.data.DeferKind.SOMEDAY
    val isNapping = !isDone && task.defer_kind == com.atonal440.alongside.data.DeferKind.UNTIL && deferUntil != null && deferUntil > now
    val isDeferred = isSomeday || isNapping
    val isFocused = !isDone && !isDeferred && !hasDoneAncestor && parseInstant(task.focused_until)?.let { it > now } == true
    val notYetOpen = opensAt != null && opensAt > now
    val isWaiting = !isDone && !isDeferred && (isBlocked || notYetOpen)
    /** Unfinished, and in a project that is archived or under an archived one. */
    val isHidden = !isDone && ws.isHidden(task.project_id)
    private val isReadyButForArchiving = !isDone && !isDeferred && !isWaiting && !hasDoneAncestor
    val isReady = isReadyButForArchiving && !isHidden
    val isRepeating = task.recurrence != null || task.duty_id != null

    /** The sooner of the hard deadline and the softer target; what "Soonest" sorts on. */
    val soonest: Instant? = listOfNotNull(target, deadline).minOrNull()

    val targetDay: LocalDate? = target?.let { dueDayOf(it, targetAllDay, zone) }
    val isOverdue = !isDone && (
        (deadline != null && deadline < now) ||
            (target != null && targetDay!! < today) ||
            (target != null && !targetAllDay && target < now)
        )
    private val soonestDay: LocalDate? = listOfNotNull(targetDay, deadlinePoint?.displayDate()).minOrNull()
    val isDueSoon = !isDone && !isDeferred && soonestDay != null &&
        ChronoUnit.DAYS.between(today, soonestDay) <= 3

    fun shows(show: Show) = when (show) {
        // Lists only hold a hidden task when its project was asked for, and there it is sorted as if that were open.
        Show.Ready -> isReadyButForArchiving
        Show.Focus -> isFocused
        Show.DueSoon -> isDueSoon
        // An open step of finished work is not ready and shows nowhere else.
        Show.Waiting -> isWaiting || (!isDone && !isDeferred && hasDoneAncestor)
        Show.Napping -> isNapping
        Show.Someday -> isSomeday
        Show.Done -> isDone
    }

    fun matches(w: When, now: Instant) = when (w) {
        When.Overdue -> isOverdue
        When.ThisWeek -> soonest != null && soonest < now.plus(7, ChronoUnit.DAYS)
        When.HasDeadline -> deadline != null
        When.NoDate -> soonest == null
    }

    fun matches(k: Kind) = when (k) {
        Kind.Actions -> !task.isPlan
        Kind.Plans -> task.isPlan
        Kind.Repeating -> isRepeating
        Kind.HasSubtasks -> subtasks.isNotEmpty()
    }
}

/** A dated label on a task row. [urgent] ones get the peach tag; the rest are plain text. */
@Immutable
data class DateLabel(val text: String, val urgent: Boolean)

fun TaskFacts.dateLabel(short: Boolean = false, today: LocalDate = this.today): DateLabel? {
    deadlinePoint?.let { point ->
        val day = point.displayDate()
        val days = ChronoUnit.DAYS.between(today, day)
        if (days <= 7 || target == null) {
            val dayText = when {
                days < 0 -> "passed ${friendlyDay(day, today = today)}"
                point is TemporalPoint.At && days == 0L -> "today ${friendlyTime(point.at, point.zone)}"
                days == 0L -> "today"
                else -> friendlyDay(day, withDayNumber = true, today = today)
            }
            return DateLabel(if (short) dayText.replaceFirstChar { it.uppercase() } else "Deadline $dayText", urgent = days <= 3)
        }
    }
    val target = target ?: return null
    val day = targetDay!!
    val days = ChronoUnit.DAYS.between(today, day)
    return when {
        days < 0 -> DateLabel(if (short) friendlyDay(day, today = today) else "Overdue · ${friendlyDay(day, withDayNumber = true, today = today)}", urgent = true)
        days == 0L -> DateLabel(
            if (targetAllDay) "Today" else if (short) friendlyTime(target) else "Today ${friendlyTime(target)}",
            urgent = true,
        )
        else -> DateLabel(if (short) friendlyDay(day, today = today) else "Aim for ${friendlyDay(day, withDayNumber = days > 6, today = today)}", urgent = false)
    }
}

/** "Every 3 days", "Weekly", "Every 2 months"; null for unreadable rules. Duty instances read "Routine". */
fun recurrenceLabel(task: Task): String? {
    val rule = task.recurrence ?: return if (task.duty_id != null) "Routine" else null
    return recurrenceLabel(rule)
}

/** The same wording for a bare RRULE string. */
fun recurrenceLabel(rule: String): String? {
    val parts = rule.removePrefix("RRULE:").split(';').associate {
        val (k, v) = it.split('=', limit = 2).let { p -> p[0] to p.getOrElse(1) { "" } }
        k.uppercase() to v
    }
    val interval = parts["INTERVAL"]?.toIntOrNull() ?: 1
    val unit = when (parts["FREQ"]?.uppercase()) {
        "DAILY" -> "day"
        "WEEKLY" -> "week"
        "MONTHLY" -> "month"
        "YEARLY" -> "year"
        else -> return "Repeats"
    }
    return when {
        interval == 1 && unit == "day" -> "Every day"
        interval == 1 -> unit.replaceFirstChar { it.uppercase() } + "ly"
        else -> "Every $interval ${unit}s"
    }
}

private val PROJECT_COLORS = listOf(0xFF6FB8F0, 0xFFF59BBB, 0xFF8CCB4E, 0xFF9A86F0, 0xFFFFB45E, 0xFF4FC9B0)

/** Stable per-project dot color, hashed the same way as the PWA's projectColor. */
fun projectColor(projectId: String?): Long {
    if (projectId == null) return 0xFFB9B3DD
    var hash = 0L
    for (ch in projectId) hash = (hash * 31 + ch.code) and 0xFFFFFFFFL
    return PROJECT_COLORS[(hash % PROJECT_COLORS.size).toInt()]
}

@Immutable
data class Counts(
    val ready: Int, val focus: Int, val dueSoon: Int, val waiting: Int,
    val napping: Int, val someday: Int, val done: Int, val overdue: Int, val pending: Int,
) {
    fun of(show: Show) = when (show) {
        Show.Ready -> ready; Show.Focus -> focus; Show.DueSoon -> dueSoon; Show.Waiting -> waiting
        Show.Napping -> napping; Show.Someday -> someday; Show.Done -> done
    }
}

/** Precomputed facts for every top-level task; subtasks live inside their parent's detail. [facts] leaves out what archiving hides. */
@Immutable
class Board(val ws: Workspace, val now: Instant = Clock.now(), val zone: ZoneId = Clock.zone) {
    val today: LocalDate = now.atZone(zone).toLocalDate()
    private val directlyBlockedIds: Set<String> = buildSet {
        for (link in ws.links) {
            if (link.link_type == com.atonal440.alongside.data.LinkType.BLOCKS && ws.task(link.from_task_id)?.isDone == false) {
                add(link.to_task_id)
            }
        }
    }
    private val allFacts: List<TaskFacts> = ws.tasks.filter { it.parent_id == null || ws.task(it.parent_id) == null }
        .map { TaskFacts(it, ws, now, zone, today, directlyBlockedIds) }
    val facts: List<TaskFacts> = allFacts.filterNot { it.isHidden }
    /** Subtasks too: a short errand is often a step of something bigger, so searching and narrowing by tag, priority or estimate look at these. */
    private val everyTask: List<TaskFacts> by lazy { ws.tasks.mapNotNull { facts(it.id) } }
    private val byId = allFacts.associateBy { it.task.id }

    fun facts(id: String): TaskFacts? = byId[id] ?: ws.task(id)?.let { TaskFacts(it, ws, now, zone, today, directlyBlockedIds) }

    val counts = Counts(
        ready = facts.count { it.isReady },
        focus = facts.count { it.isFocused },
        dueSoon = facts.count { it.isDueSoon },
        waiting = facts.count { it.isWaiting },
        napping = facts.count { it.isNapping },
        someday = facts.count { it.isSomeday },
        done = facts.count { it.isDone },
        overdue = facts.count { it.isOverdue && !it.isDeferred },
        pending = facts.count { !it.isDone },
    )

    fun filtered(filters: Filters): List<TaskFacts> {
        val q = filters.query.trim()
        // A project means its subprojects too. Archived ones stay out unless one of them is what was picked.
        // One deleted since it was picked no longer narrows the list: the sheet has nothing left to unpick.
        val picked = filters.projects.filter { it == INBOX || ws.project(it) != null }.flatMapTo(mutableSetOf(), ws::projectTree)
        val opened = filters.projects.filter(ws::isHidden).flatMapTo(mutableSetOf(), ws::projectTree)
        return (if (filters.narrowsPlanning || q.isNotEmpty()) everyTask else allFacts).asSequence()
            .filter { f -> !f.isHidden || f.task.project_id in opened }
            .filter { f -> filters.show.any { f.shows(it) } }
            .filter { f -> filters.whens.isEmpty() || filters.whens.any { f.matches(it, now) } }
            .filter { f -> picked.isEmpty() || (f.task.project_id ?: INBOX) in picked }
            .filter { f -> filters.kinds.isEmpty() || filters.kinds.any { f.matches(it) } }
            .filter { f -> filters.tags.isEmpty() || f.tags.any { it.id in filters.tags } }
            .filter { f -> filters.priorities.isEmpty() || f.task.priority in filters.priorities }
            .filter { f -> filters.maxEstimateMinutes.let { most -> most == null || f.task.estimate_minutes?.let { it <= most } == true } }
            .filter { f ->
                q.isEmpty() || f.task.title.contains(q, ignoreCase = true) || f.task.notes?.contains(q, ignoreCase = true) == true ||
                    f.tags.any { "@${it.title}".contains(q, ignoreCase = true) }
            }
            .sortedWith(comparator(filters.order, filters.show == setOf(Show.Done)))
            .toList()
    }

    private val cachedTodayProgress: Pair<Int, Int> by lazy {
        fun dueToday(f: TaskFacts) = f.isOverdue || f.targetDay?.let { it <= today } == true ||
            f.deadlinePoint?.displayDate()?.let { it <= today } == true
        val left = facts.count { (it.isReady && (dueToday(it) || it.isFocused)) }
        val done = facts.count { it.isDone && parseInstant(it.task.updated_at)?.atZone(zone)?.toLocalDate() == today }
        done to left
    }

    /** What "today" means for the progress widget: due or focused today, plus what got done today. */
    fun todayProgress(): Pair<Int, Int> = cachedTodayProgress

    /** The headline task for the focus widget: a focused one, else the most pressing ready one. */
    fun headline(): TaskFacts? = facts.filter { it.isFocused }.minWithOrNull(comparator(Order.Soonest, false))
        ?: facts.filter { it.isReady }.minWithOrNull(comparator(Order.Soonest, false))

    companion object {
        fun comparator(order: Order, doneView: Boolean): Comparator<TaskFacts> = when {
            doneView -> compareByDescending { it.task.updated_at }
            order == Order.Newest -> compareByDescending { it.task.created_at }
            order == Order.AtoZ -> compareBy { it.task.title.lowercase() }
            else -> compareBy<TaskFacts> { !it.isFocused }
                .thenBy(nullsLast()) { it.soonest }
                .thenBy { it.task.created_at }
        }
    }
}

/** Header line under the greeting: "6 ready, 2 napping, nothing on fire." */
fun Counts.summary(): String {
    val parts = mutableListOf("$ready ready")
    if (napping > 0) parts += "$napping napping"
    if (waiting > 0) parts += "$waiting waiting"
    val fire = when (overdue) {
        0 -> "nothing on fire."
        1 -> "1 thing overdue."
        else -> "$overdue things overdue."
    }
    return parts.joinToString(", ") + ", " + fire
}

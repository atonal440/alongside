package com.atonal440.alongside.domain

import androidx.compose.runtime.Immutable
import com.atonal440.alongside.data.Duty
import com.atonal440.alongside.data.DutyStatus
import com.atonal440.alongside.data.LinkType
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.Workspace
import com.atonal440.alongside.data.sync.subtreeIds
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * The project tree, what a project says about itself, and what changing one would do. Pure, and the same rules as
 * `shared/projects.ts`, `pwa/src/domain/projects.ts` and `pwa/src/domain/order.ts`.
 */

/** How deep projects nest: `MAX_PROJECT_DEPTH` in shared/hierarchy.ts. */
const val MAX_PROJECT_DEPTH = 5

/** Siblings by position, then those without one, oldest first. */
val projectOrder: Comparator<Project> = compareBy<Project, Double?>(nullsLast()) { it.position }.thenBy { it.created_at }.thenBy { it.id }

/** [depth] is 0 at the top of the list the tree was built from. */
@Immutable
data class ProjectNode(val project: Project, val depth: Int, val children: List<ProjectNode>)

/** The given projects as a tree in display order. One whose parent is not among them is at the top. */
fun projectTreeOf(projects: Collection<Project>): List<ProjectNode> {
    val ids = projects.mapTo(HashSet()) { it.id }
    val childrenOf = projects.groupBy { p -> p.parent_id?.takeIf { it in ids } }
    fun under(parent: String?, depth: Int): List<ProjectNode> =
        childrenOf[parent].orEmpty().sortedWith(projectOrder).map { ProjectNode(it, depth, under(it.id, depth + 1)) }
    return under(null, 0)
}

fun List<ProjectNode>.flatten(): List<ProjectNode> = flatMap { listOf(it) + it.children.flatten() }

/** The project's ancestors from the top down, ending with itself. Loop-safe; a missing parent ends the chain. */
fun Workspace.projectPath(id: String): List<Project> {
    val path = ArrayDeque<Project>()
    val seen = HashSet<String>()
    var at = project(id)
    while (at != null && seen.add(at.id)) {
        path.addFirst(at)
        at = project(at.parent_id)
    }
    return path
}

/** "Home / Garden". */
fun Workspace.pathTitle(id: String): String = projectPath(id).joinToString(" / ") { it.title }

/** Where a project can go: open projects outside its own subtree that leave room for all of it. Null is a new project. */
fun Workspace.parentChoices(movingId: String?): List<ProjectNode> {
    val inside = movingId?.let(::projectTree).orEmpty()
    val height = if (movingId == null) 1 else inside.maxOf { projectPath(it).size } - projectPath(movingId).size + 1
    return projectTreeOf(openProjects).flatten().filter { it.project.id !in inside && it.depth + 1 + height <= MAX_PROJECT_DEPTH }
}

/** A project's siblings that are listed beside it, itself included, in display order. */
fun Workspace.projectSiblings(project: Project): List<Project> =
    projects.filter { it.parent_id == project.parent_id && (it.id == project.id || !isHidden(it.id)) }.sortedWith(projectOrder)

// ---------- Facts ----------

/** What a project shows about itself, computed from the tasks in it and under it. */
@Immutable
data class ProjectFacts(
    /** Unfinished tasks. Steps count with their task, unless that is finished. */
    val open: Int,
    /** Unfinished tasks and steps whose own due day, due time or deadline has passed. */
    val overdue: Int,
    /** Unfinished tasks with neither a due date nor a deadline. A step of an open task seldom has one, so it doesn't count. */
    val undated: Int,
    /** The earliest day, today or later, that one is due or has its deadline. */
    val nextDay: LocalDate?,
    val lastActivity: Instant?,
)

private fun Workspace.isListed(task: Task) = !task.isDone && task.parent_id?.let(::task)?.isDone != false

/** The days a task's own due date and deadline fall on, and whether its due day, due time or deadline has passed. Ancestors' dates don't count. */
class OwnDates(val dueDay: LocalDate?, val deadlineDay: LocalDate?, val passed: Boolean) {
    val first: LocalDate? = listOfNotNull(dueDay, deadlineDay).minOrNull()
}

fun ownDates(task: Task, now: Instant, zone: ZoneId): OwnDates {
    val due = parseInstant(task.due_date)
    val dueDay = due?.let { dueDayOf(it, task.due_all_day ?: true, zone) }
    val deadline = parseTemporalPoint(task.deadline)
    val passed = (due != null && if (task.due_all_day == false) due <= now else dueDay!! < now.atZone(zone).toLocalDate()) ||
        (deadline != null && deadline.deadlineBoundary() <= now)
    return OwnDates(dueDay, deadline?.displayDate(), passed)
}

private fun Workspace.factsOf(tasks: List<Task>, now: Instant, zone: ZoneId): ProjectFacts {
    val today = now.atZone(zone).toLocalDate()
    var overdue = 0
    var undated = 0
    var next: LocalDate? = null
    for (task in tasks) {
        if (task.isDone) continue
        val dates = ownDates(task, now, zone)
        if (dates.passed) overdue++
        if (dates.first == null && isListed(task)) undated++
        for (day in listOfNotNull(dates.dueDay, dates.deadlineDay)) if (day >= today && (next == null || day < next)) next = day
    }
    return ProjectFacts(tasks.count { isListed(it) }, overdue, undated, next, tasks.mapNotNull { parseInstant(it.updated_at) }.maxOrNull())
}

/** The facts of each of [projects], over itself and those of them under it. */
fun Board.projectFacts(projects: Collection<Project>): Map<String, ProjectFacts> {
    val tasksIn = ws.tasks.groupBy { it.project_id }
    val parents = projects.associate { it.id to it.parent_id }
    return projects.associate { p -> p.id to ws.factsOf(subtreeIds(parents, p.id).flatMap { tasksIn[it].orEmpty() }, now, zone) }
}

/** "5 open · 1 overdue · Next: Fri". Overdue comes apart so that it can be coloured. */
fun ProjectFacts.openText() = "$open open"
fun ProjectFacts.moreText(today: LocalDate): String = listOfNotNull(
    undated.takeIf { it > 0 }?.let { "$it undated" },
    nextDay?.let { "Next: ${friendlyDay(it, today = today)}" },
).joinToString(" · ")

// ---------- One project on show ----------

/** The unfinished tasks of one project. [path] says where it is under the project on show; null is that project itself. */
@Immutable
data class ProjectSection(val project: Project, val path: String?, val tasks: List<TaskFacts>)

@Immutable
class ProjectView(
    val project: Project,
    /** The projects above it, from the top. */
    val above: List<Project>,
    /** The archived project that hides it: itself or one above. */
    val hiddenBy: Project?,
    val children: List<Project>,
    val facts: Map<String, ProjectFacts>,
    /** Its own tasks first, then its subprojects in tree order. Empty ones are left out. */
    val sections: List<ProjectSection>,
    val done: List<TaskFacts>,
    val series: List<Duty>,
)

/** An open project is shown without its archived parts, an archived one with everything in it. Null when it is gone. */
fun Board.projectView(id: String): ProjectView? {
    val project = ws.project(id) ?: return null
    val hiddenBy = ws.projectPath(id).lastOrNull { !it.isActive }
    val shown = if (hiddenBy != null) ws.projects else ws.openProjects
    val scope = subtreeIds(shown.associate { it.id to it.parent_id }, id)
    val nodes = projectTreeOf(shown.filter { it.id in scope }).flatten()
    val mine = ws.tasks.filter { it.project_id in scope }
    val listed = mine.filter { ws.isListed(it) }.mapNotNull { facts(it.id) }.groupBy { it.task.project_id }
    val order = compareBy<TaskFacts> { it.isDeferred }.then(Board.comparator(Order.Soonest, false))
    val depth = ws.projectPath(id).size
    return ProjectView(
        project = project,
        above = ws.projectPath(id).dropLast(1),
        hiddenBy = hiddenBy,
        children = nodes.first { it.project.id == id }.children.map { it.project },
        facts = projectFacts(nodes.map { it.project }),
        sections = nodes.mapNotNull { (p) ->
            val tasks = listed[p.id] ?: return@mapNotNull null
            ProjectSection(p, if (p.id == id) null else ws.projectPath(p.id).drop(depth).joinToString(" / ") { it.title }, tasks.sortedWith(order))
        },
        done = mine.filter { it.isDone && it.parent_id?.let(ws::task) == null }.mapNotNull { facts(it.id) }.sortedWith(Board.comparator(Order.Soonest, true)),
        series = ws.duties.filter { it.project_id in scope && !it.isEnded }.sortedBy { it.title.lowercase() },
    )
}

// ---------- Archiving and deleting ----------

private fun count(n: Int, noun: String) = "$n $noun${if (n == 1) "" else "s"}"

/**
 * What archiving does, for the question before it. Parts already archived are left out: they don't leave the lists again.
 * The app keeps no reminders to count, so it can only say what happens to them.
 */
fun Workspace.archiveEffects(id: String): String {
    val scope = subtreeIds(openProjects.associate { it.id to it.parent_id }, id)
    val whole = projectTree(id)
    val open = tasks.filter { it.project_id in scope && !it.isDone }.mapTo(HashSet()) { it.id }
    val activeSeries = duties.count { it.project_id in scope && it.status == DutyStatus.ACTIVE }
    val waiting = links.filter { link ->
        link.link_type == LinkType.BLOCKS && link.from_task_id in open && task(link.to_task_id)?.let { !it.isDone && it.project_id !in whole } == true
    }.distinctBy { it.to_task_id }.size
    val subprojects = scope.size - 1
    return listOfNotNull(
        "It${if (subprojects > 0) ", ${count(subprojects, "subproject")}" else ""} and ${count(open.size, "open task")} leave your lists. Reopening it brings everything back.",
        activeSeries.takeIf { it > 0 }?.let { "${count(it, "routine")} will make no tasks until then." },
        if (open.isNotEmpty()) "Any reminders on those tasks will still ring." else null,
        waiting.takeIf { it > 0 }?.let { "${count(it, "task")} elsewhere will still wait on them." },
    ).joinToString(" ")
}

/** Why a project can't be deleted yet, or null. */
fun Workspace.deleteBlocker(id: String): String? {
    val under = projectTree(id).size - 1
    return if (under == 0) null else "It has ${count(under, "subproject")}. Move or delete ${if (under == 1) "that" else "those"} first."
}

/** What deleting does, for the question before it. */
fun Workspace.deleteEffects(id: String): String {
    val mine = tasks.filter { it.project_id == id }
    val series = duties.filter { it.project_id == id && !it.isEnded }
    val kept = listOfNotNull(mine.size.takeIf { it > 0 }?.let { count(it, "task") }, series.size.takeIf { it > 0 }?.let { count(it, "routine") })
    val open = mine.count { !it.isDone }
    val active = series.count { it.status == DutyStatus.ACTIVE }
    return listOfNotNull(
        if (kept.isEmpty()) "It is empty." else "Its ${kept.joinToString(" and ")} ${if (mine.size + series.size == 1) "stays" else "stay"}, with no project.",
        if (isHidden(id) && open > 0) "${count(open, "open task")} will be back in your lists." else null,
        if (isHidden(id) && active > 0) "${count(active, "active routine")} will be paused." else null,
        "This can't be undone.",
    ).joinToString(" ")
}

// ---------- Order ----------

/** One position to write. [after] is the sibling written just before: without that write this one would land in the wrong place. */
data class PositionWrite(val id: String, val position: Double, val after: String? = null)

private fun chained(writes: List<Pair<String, Double>>) = writes.mapIndexed { i, (id, position) -> PositionWrite(id, position, writes.getOrNull(i - 1)?.first) }

/**
 * The writes that put [id] at [index] among its siblings, given in display order without it. Usually that is one write.
 * Siblings never positioned sort last, so those ahead need a position too, and when no number is left before the next
 * one, those behind move up. The writes are in an order that can stop anywhere and leave the rest where they were.
 */
fun placeAt(siblings: List<Pair<String, Double?>>, id: String, index: Int): List<PositionWrite> {
    val at = index.coerceIn(0, siblings.size)
    val ahead = siblings.take(at)
    val next = siblings.getOrNull(at)?.second
    val writes = mutableListOf<Pair<String, Double>>()
    var last: Double? = null
    for ((sibling, position) in ahead) {
        if (position != null) { last = position; continue }
        last = (last ?: 0.0) + 1
        writes += sibling to last
    }
    val before = last
    val position = if (next == null) (before ?: 0.0) + 1 else if (before == null) next - 1 else (before + next) / 2
    if ((before == null || position > before) && (next == null || position < next)) return chained(writes + (id to position))
    // Two neighbours with the same number, or too close for one between: none ahead was unpositioned.
    var top = (before ?: 0.0) + 1
    val shifted = mutableListOf(id to top)
    for ((sibling, stored) in siblings.drop(at)) {
        if (stored == null || stored > top) break
        shifted += sibling to ++top
    }
    if (top + 1 > top && top > (before ?: 0.0)) return chained(shifted.reversed())
    // Numbers so large that adding one changes nothing: start again from 1.
    val all = ahead + (id to null) + siblings.drop(at)
    return chained(all.mapIndexedNotNull { i, (sibling, stored) -> if (stored == i + 1.0) null else sibling to i + 1.0 })
}

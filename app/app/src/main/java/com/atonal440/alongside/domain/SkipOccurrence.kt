package com.atonal440.alongside.domain

import com.atonal440.alongside.data.Task
import com.atonal440.alongside.data.sync.Intent

/** The changes that let go of a task a series made; the same as the PWA's `skipOccurrenceAction`. */

private fun List<Task>.stepsOf(task: Task) = filter { it.parent_id == task.id }
private fun hasOpen(task: Task, tasks: List<Task>): Boolean = !task.isDone || tasks.stepsOf(task).any { hasOpen(it, tasks) }

/** True when the task, or anything under it, is done. */
fun hasDone(task: Task, tasks: List<Task>): Boolean = task.isDone || tasks.stepsOf(task).any { hasDone(it, tasks) }

/** Deletes a task after everything under it, since one with steps can't be deleted. */
fun dropIntents(task: Task, tasks: List<Task>): List<Intent> =
    tasks.stepsOf(task).flatMap { dropIntents(it, tasks) } + Intent.Delete(task.id)

/** Completes a task once its open steps are gone. An open step with something done under it is completed instead, to keep that. */
fun finishIntents(task: Task, tasks: List<Task>): List<Intent> {
    val steps = tasks.stepsOf(task).filter { hasOpen(it, tasks) }
        .flatMap { if (!hasDone(it, tasks)) dropIntents(it, tasks) else finishIntents(it, tasks) }
    return if (task.isDone) steps else steps + Intent.Complete(task.id, null)
}

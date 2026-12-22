package com.atonal440.alongside.ui.components

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularWavyProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.domain.Step
import com.atonal440.alongside.domain.TaskFacts
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive

/** How many steps are done, where the check of a task without steps would be. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun StepsRing(done: Int, total: Int, modifier: Modifier = Modifier, size: Dp = 44.dp) {
    val c = LocalColors.current
    val progress by animateFloatAsState(
        targetValue = done.toFloat() / total.coerceAtLeast(1),
        animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
        label = "stepsRing",
    )
    Box(
        modifier.size(size).clearAndSetSemantics { contentDescription = "$done of $total steps done" },
        contentAlignment = Alignment.Center,
    ) {
        CircularWavyProgressIndicator(
            progress = { progress.coerceIn(0f, 1f) },
            modifier = Modifier.size(size),
            color = if (done == total) c.lime else c.focusAccent,
            trackColor = c.segOff,
        )
        Text("$done/$total", style = Type.tag.copy(fontSize = 11.sp), color = c.ink, maxLines = 1)
    }
}

/** The check of one step, or how far along it is while it has unfinished steps of its own. */
@Composable
fun StepCheck(step: Step, onComplete: () -> Unit, color: Color = LocalColors.current.ink) {
    if (step.task.isDone || step.canFinish) PebbleCheck(step.task.title, done = step.task.isDone, onComplete = onComplete, color = color)
    else StepsRing(step.stepsDone, step.stepsTotal)
}

/**
 * The steps of a task that can't be finished before they are. The current one fills most of the width and owns the
 * check; the ones before and after peek in from the sides. Finishing it brings up the next.
 */
@Composable
fun StepCarousel(facts: TaskFacts, onOpenStep: (String) -> Unit, onCompleteStep: (String) -> Unit, modifier: Modifier = Modifier) {
    val steps by rememberUpdatedState(facts.steps)
    val currentId = facts.currentStep?.task?.id
    val pager = rememberPagerState(initialPage = steps.indexOfFirst { it.task.id == currentId }.coerceAtLeast(0)) { steps.size }
    // Saved like the pager's page: a row scrolled out of sight may come back after its current step has changed.
    var followed by rememberSaveable { mutableStateOf(currentId) }
    var moving by remember { mutableStateOf(false) }
    LaunchedEffect(currentId) {
        // Only from the step that was current: someone looking at another one is not taken away from it.
        val follows = moving || steps.getOrNull(pager.currentPage)?.task?.id == followed
        val to = steps.indexOfFirst { it.task.id == currentId }
        if (follows && to >= 0 && to != pager.currentPage) {
            // Still set when a newer current step cuts this short, which then carries on from wherever it got to.
            moving = true
            try {
                pager.animateScrollToPage(to)
            } catch (e: CancellationException) {
                // A swipe took over, unless this effect itself was replaced.
                if (!currentCoroutineContext().isActive) throw e
            }
            moving = false
        }
        followed = currentId
    }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalPager(
            state = pager,
            contentPadding = PaddingValues(horizontal = 22.dp),
            pageSpacing = 6.dp,
            verticalAlignment = Alignment.Top,
            key = { steps.getOrNull(it)?.task?.id ?: it },
        ) { page ->
            steps.getOrNull(page)?.let { step ->
                StepCard(step, "Step ${page + 1} of ${steps.size}", step.task.id == currentId, { onOpenStep(step.task.id) }, { onCompleteStep(step.task.id) })
            }
        }
        if (steps.size in 2..MAX_DOTS) StepDots(pager, Modifier.align(Alignment.CenterHorizontally))
    }
}

@Composable
private fun StepCard(step: Step, place: String, current: Boolean, onOpen: () -> Unit, onComplete: () -> Unit) {
    val c = LocalColors.current
    Surface(
        onClick = onOpen,
        shape = RoundedCornerShape(16.dp),
        color = when {
            step.task.isDone -> c.limeContainer
            current -> c.card
            else -> c.soft
        },
        contentColor = c.ink,
        border = if (current) BorderStroke(2.dp, c.ink) else null,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            Modifier.heightIn(min = 68.dp).padding(start = 6.dp, end = 14.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StepCheck(step, onComplete)
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(place, style = Type.tag, color = if (step.task.isDone) c.onLimeContainer else c.muted)
                Text(
                    step.task.title,
                    style = Type.rowTitle.copy(fontSize = Type.body.fontSize),
                    color = when {
                        step.task.isDone -> c.onLimeContainer
                        current -> c.ink
                        else -> c.muted
                    },
                    textDecoration = if (step.task.isDone) TextDecoration.LineThrough else null,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** Past this many the dots would say less than "Step 4 of 12" does. */
private const val MAX_DOTS = 10

@Composable
private fun StepDots(pager: PagerState, modifier: Modifier = Modifier) {
    val c = LocalColors.current
    Row(modifier.clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        repeat(pager.pageCount) { page ->
            val shown = page == pager.currentPage
            val width by animateDpAsState(if (shown) 18.dp else 6.dp, MaterialTheme.motionScheme.fastSpatialSpec(), label = "stepDot")
            Box(Modifier.size(width.coerceAtLeast(6.dp), 6.dp).clip(CircleShape).background(if (shown) c.ink else c.line))
        }
    }
}

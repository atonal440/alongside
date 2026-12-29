package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.data.DutyStep
import com.atonal440.alongside.domain.StepLimits
import com.atonal440.alongside.domain.setSummary
import com.atonal440.alongside.domain.stepDayLabel
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.components.IconBtn
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type

/** The steps every occurrence starts with, each on its own day, and how early the task shows up. */
@Composable
internal fun StepsEditor(steps: List<DutyStep>, leadDays: Int, problem: String?, onSteps: (List<DutyStep>) -> Unit, onLeadDays: (Int) -> Unit) {
    val c = LocalColors.current
    fun change(index: Int, step: DutyStep) = onSteps(steps.toMutableList().also { it[index] = step })
    fun move(index: Int, by: Int) = onSteps(steps.toMutableList().also { it.add(index + by, it.removeAt(index)) })

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SheetLabel("Steps, every time")
        steps.forEachIndexed { index, step ->
            val name = step.title.trim().ifEmpty { "step ${index + 1}" }
            Surface(shape = RoundedCornerShape(20.dp), color = c.soft, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { Field(step.title, { change(index, step.copy(title = it)) }, "Step ${index + 1}", Type.body) }
                        if (index > 0) IconBtn(AppIcons.ArrowUp, "Move $name up", { move(index, -1) }, size = 18.dp)
                        if (index < steps.lastIndex) IconBtn(AppIcons.ArrowDown, "Move $name down", { move(index, 1) }, size = 18.dp)
                        IconBtn(AppIcons.Close, "Remove $name", { onSteps(steps.filterIndexed { i, _ -> i != index }) }, size = 18.dp)
                    }
                    val offset = step.dayOffset
                    if (offset == null) {
                        FilterChip("Give it a day", selected = false, onClick = { change(index, step.copy(dayOffset = 0)) }, height = 36.dp)
                    } else {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconBtn(AppIcons.Back, "Put $name a day earlier", { if (offset > -StepLimits.DAYS_MAX) change(index, step.copy(dayOffset = offset - 1)) }, size = 18.dp)
                            Text(stepDayLabel(offset), style = Type.label, color = c.ink, textAlign = TextAlign.Center, modifier = Modifier.weight(1f))
                            IconBtn(AppIcons.ChevronRight, "Put $name a day later", { if (offset < StepLimits.DAYS_MAX) change(index, step.copy(dayOffset = offset + 1)) }, size = 18.dp)
                            FilterChip("No day", selected = false, onClick = { change(index, step.copy(dayOffset = null)) }, height = 36.dp)
                        }
                    }
                }
            }
        }
        if (steps.size < StepLimits.STEPS_MAX) FilterChip("+ Add a step", selected = false, onClick = { onSteps(steps + DutyStep("")) })
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Show it early", style = Type.label, color = c.ink, modifier = Modifier.weight(1f))
            IconBtn(AppIcons.Back, "Show it later", { if (leadDays > 0) onLeadDays(leadDays - 1) }, size = 18.dp)
            Text(if (leadDays == 1) "1 day" else "$leadDays days", style = Type.label, color = c.ink)
            IconBtn(AppIcons.ChevronRight, "Show it a day earlier", { if (leadDays < StepLimits.DAYS_MAX) onLeadDays(leadDays + 1) }, size = 18.dp)
        }
        setSummary(steps, leadDays)?.let { Text(it, style = Type.meta, color = c.muted) }
        problem?.let { LimitNote(it) }
    }
}

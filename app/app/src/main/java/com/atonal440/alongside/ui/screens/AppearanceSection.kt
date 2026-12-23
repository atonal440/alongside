package com.atonal440.alongside.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.appearance.rememberToday
import com.atonal440.alongside.ui.components.FilterChip
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.ui.theme.SystemPalette
import com.atonal440.alongside.ui.theme.ThemePalette
import com.atonal440.alongside.ui.theme.Type
import java.time.DayOfWeek
import java.util.Locale

/**
 * Light, dark or system; then the weekly cycle (a palette for each day), one palette, or the phone's own colors where
 * Android offers them. Changes apply at once and are saved on this phone.
 */
@Composable
fun AppearanceSection(theme: ThemePrefs, onTheme: (ThemePrefs) -> Unit) {
    val c = LocalColors.current
    val today by rememberToday()

    Text("Appearance".uppercase(), style = Type.section, color = c.muted, modifier = Modifier.padding(bottom = 8.dp))
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        color = c.card,
        border = BorderStroke(1.dp, c.divider),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("Mode", style = Type.rowTitle, color = c.ink)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ThemeMode.entries.forEach { mode ->
                    FilterChip(
                        text = when (mode) { ThemeMode.Light -> "Light"; ThemeMode.Dark -> "Dark"; ThemeMode.System -> "System" },
                        selected = theme.mode == mode,
                        onClick = { onTheme(theme.copy(mode = mode)) },
                        sheetStyle = true,
                    )
                }
            }

            Text("Color scheme", style = Type.rowTitle, color = c.ink)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip("Weekly cycle", theme.cycle && !theme.systemColors, { onTheme(theme.copy(cycle = true, systemColors = false)) }, sheetStyle = true)
                FilterChip("One palette", !theme.cycle && !theme.systemColors, { onTheme(theme.copy(cycle = false, systemColors = false)) }, sheetStyle = true)
                if (SystemPalette.supported) {
                    FilterChip("System colors", theme.systemColors, { onTheme(theme.copy(systemColors = true)) }, sheetStyle = true)
                }
            }
            Text(
                when {
                    theme.systemColors -> "Using your phone's colors, which Android takes from the wallpaper or from the color you picked in its settings."
                    theme.cycle -> "Using ${theme.paletteFor(today).name} today. The palette changes at midnight."
                    else -> "Using ${theme.paletteFor(today).name} every day."
                },
                style = Type.meta,
                color = c.muted,
            )

            // With the phone's colors there is nothing to pick here.
            if (!theme.systemColors && theme.cycle) {
                val names = remember { (1..7).map { DayOfWeek.of(it).getDisplayName(java.time.format.TextStyle.FULL, Locale.getDefault()) } }
                Column {
                    names.forEachIndexed { i, day ->
                        WeekDayRow(
                            day = day,
                            isToday = i == today.dayOfWeek.ordinal,
                            palette = Palettes.byId(theme.week.getOrNull(i)),
                            onPick = { onTheme(theme.withDay(i, it.id)) },
                        )
                    }
                }
            } else if (!theme.systemColors) {
                Column {
                    Palettes.all.forEach { p ->
                        PaletteRow(p, selected = theme.fixedId == p.id, onClick = { onTheme(theme.copy(fixedId = p.id)) })
                    }
                }
            }

            if (theme.systemColors) {
                Text(
                    "The launcher icon stays lavender. To tint it like your other apps, turn on themed icons in your home screen settings.",
                    style = Type.meta,
                    color = c.muted,
                )
            } else {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Match launcher icon", style = Type.rowTitle, color = c.ink)
                        Text("The icon takes the day's colors. Some launchers drop a home-screen shortcut when it changes. Off keeps the lavender icon.", style = Type.meta, color = c.muted)
                    }
                    Switch(
                        checked = theme.matchIcon,
                        onCheckedChange = { onTheme(theme.copy(matchIcon = it)) },
                        modifier = Modifier.padding(start = 12.dp),
                        colors = SwitchDefaults.colors(
                            checkedTrackColor = c.focusAccent,
                            checkedThumbColor = c.card,
                            uncheckedTrackColor = c.segOff,
                            uncheckedThumbColor = c.card,
                            uncheckedBorderColor = c.line,
                        ),
                    )
                }
            }
        }
    }
}

@Composable
private fun Swatches(palette: ThemePalette) {
    val c = LocalColors.current
    Row(horizontalArrangement = Arrangement.spacedBy((-6).dp)) {
        listOf(palette.light.nav, palette.light.lavender, palette.light.peach).forEach { color ->
            Box(Modifier.size(20.dp).clip(CircleShape).background(color).border(2.dp, c.card, CircleShape))
        }
    }
}

@Composable
private fun WeekDayRow(day: String, isToday: Boolean, palette: ThemePalette, onPick: (ThemePalette) -> Unit) {
    val c = LocalColors.current
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .clip(RoundedCornerShape(14.dp))
                .background(if (isToday) c.focusBg else androidx.compose.ui.graphics.Color.Transparent)
                .clickable(role = Role.Button) { open = true }
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(day, style = Type.label, color = c.ink, modifier = Modifier.width(96.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Swatches(palette)
            Text(palette.name, style = Type.body, color = c.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (isToday) {
                Text(
                    "Today",
                    style = Type.tag,
                    color = c.onPeachContainer,
                    modifier = Modifier.clip(CircleShape).background(c.peachContainer).padding(horizontal = 8.dp, vertical = 2.dp),
                )
            }
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, shape = RoundedCornerShape(20.dp), containerColor = c.surface) {
            Palettes.all.forEach { p ->
                DropdownMenuItem(
                    text = { Text(p.name, style = Type.label) },
                    leadingIcon = { Swatches(p) },
                    onClick = { open = false; onPick(p) },
                )
            }
        }
    }
}

@Composable
private fun PaletteRow(palette: ThemePalette, selected: Boolean, onClick: () -> Unit) {
    val c = LocalColors.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) c.focusBg else androidx.compose.ui.graphics.Color.Transparent)
            .clickable(role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Swatches(palette)
        Text(palette.name, style = Type.body, color = c.ink, modifier = Modifier.weight(1f))
        if (selected) Text("Selected", style = Type.tag, color = c.focusAccent)
    }
}

package com.atonal440.alongside.widget

import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.glance.color.ColorProvider
import androidx.glance.unit.ColorProvider as GlanceColorProvider
import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.ui.theme.AlongsideColors
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.ui.theme.ThemePalette
import java.time.LocalDate

/**
 * The widgets' colors for one palette and mode. With the phone-following mode each color carries both the light and
 * the dark value, so the system flips them with no redraw; with Light or Dark chosen in the app both values are the same.
 */
class WidgetColors(val palette: ThemePalette, val mode: ThemeMode) {
    private fun pick(select: (AlongsideColors) -> Color): GlanceColorProvider = when (mode) {
        ThemeMode.System -> ColorProvider(day = select(palette.light), night = select(palette.dark))
        ThemeMode.Light -> fixed(select(palette.light))
        ThemeMode.Dark -> fixed(select(palette.dark))
    }

    private fun fixed(color: Color) = ColorProvider(day = color, night = color)

    val ground = pick { it.ground }
    val card = pick { it.card }
    val softBg = pick { it.soft }
    val ink = pick { it.ink }
    val muted = pick { it.muted }
    val focusBg = pick { it.focusBg }
    val focusAccent = pick { it.focusAccent }
    val urgentBg = pick { it.urgentBg }
    val urgentFg = pick { it.urgentFg }
    val peach = pick { it.peach }
    val onPeach = pick { it.onPeach }
    val lime = pick { it.lime }
    val limeContainer = pick { it.limeContainer }
    val onLimeContainer = pick { it.onLimeContainer }
    val nav = pick { it.nav }

    // The footer dock text and the Today card's marks sit on surfaces that are dark in both modes, or lime in both.
    val navFg = fixed(palette.light.noteFg)
    val darkInk = fixed(palette.light.ink)

    // The Focus widget's complete button is ink on lime in light mode and lime on ink in dark mode.
    val focusActionBg = when (mode) {
        ThemeMode.System -> ColorProvider(day = palette.light.ink, night = palette.dark.lime)
        ThemeMode.Light -> fixed(palette.light.ink)
        ThemeMode.Dark -> fixed(palette.dark.lime)
    }
    val focusActionFg = when (mode) {
        ThemeMode.System -> ColorProvider(day = palette.light.lime, night = palette.dark.ink)
        ThemeMode.Light -> fixed(palette.light.lime)
        ThemeMode.Dark -> fixed(palette.dark.ink)
    }

    companion object {
        fun of(prefs: ThemePrefs, today: LocalDate) = WidgetColors(prefs.paletteFor(today), prefs.mode)

        val default = WidgetColors(Palettes.default, ThemeMode.System)
    }
}

internal val LocalWidgetColors = staticCompositionLocalOf { WidgetColors.default }

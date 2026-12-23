package com.atonal440.alongside.widget

import android.content.Context
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.glance.color.ColorProvider
import androidx.glance.unit.ColorProvider as GlanceColorProvider
import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.ui.theme.AlongsideColors
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.ui.theme.SystemPalette
import com.atonal440.alongside.ui.theme.SystemRole
import com.atonal440.alongside.ui.theme.SystemRoles
import com.atonal440.alongside.ui.theme.ThemePalette
import java.time.LocalDate

/**
 * The widgets' colors for one palette and mode. With the phone-following mode each color carries both the light and
 * the dark value, so the system flips them with no redraw; with Light or Dark chosen in the app both values are the same.
 *
 * With [system] (the phone's own colors) each color is a resource rather than a value, so a new wallpaper reaches the
 * widgets with no redraw too: Android tells no app that isn't running that its colors changed.
 */
class WidgetColors(val palette: ThemePalette, val mode: ThemeMode, val system: Boolean = false) {
    private fun pick(role: () -> SystemRole, select: (AlongsideColors) -> Color): GlanceColorProvider =
        if (system) resource(role()) else pick(select)

    private fun pick(select: (AlongsideColors) -> Color): GlanceColorProvider = when (mode) {
        ThemeMode.System -> ColorProvider(day = select(palette.light), night = select(palette.dark))
        ThemeMode.Light -> fixed(select(palette.light))
        ThemeMode.Dark -> fixed(select(palette.dark))
    }

    private fun resource(role: SystemRole): GlanceColorProvider = GlanceColorProvider(
        when (mode) {
            ThemeMode.System -> role.auto
            ThemeMode.Light -> role.light
            ThemeMode.Dark -> role.dark
        },
    )

    private fun fixed(color: Color) = ColorProvider(day = color, night = color)

    val ground = pick({ SystemRoles.ground }) { it.ground }
    val card = pick({ SystemRoles.card }) { it.card }
    val softBg = pick({ SystemRoles.soft }) { it.soft }
    val ink = pick({ SystemRoles.ink }) { it.ink }
    val muted = pick({ SystemRoles.muted }) { it.muted }
    val focusBg = pick({ SystemRoles.focusBg }) { it.focusBg }
    val focusAccent = pick({ SystemRoles.focusAccent }) { it.focusAccent }
    val urgentBg = pick { it.urgentBg }
    val urgentFg = pick { it.urgentFg }
    val peach = pick({ SystemRoles.peach }) { it.peach }
    val onPeach = pick({ SystemRoles.onPeach }) { it.onPeach }
    val lime = pick({ SystemRoles.lime }) { it.lime }
    val limeContainer = pick({ SystemRoles.limeContainer }) { it.limeContainer }
    val onLimeContainer = pick({ SystemRoles.onLimeContainer }) { it.onLimeContainer }
    val nav = pick({ SystemRoles.nav }) { it.nav }

    // The footer dock text and the Today card's marks sit on surfaces that are dark in both modes, or lime in both.
    val navFg = if (system) GlanceColorProvider(SystemRoles.noteFg.light) else fixed(palette.light.noteFg)
    val darkInk = if (system) GlanceColorProvider(SystemRoles.ink.light) else fixed(palette.light.ink)

    // The Focus widget's complete button is lime on ink in light mode and ink on lime in dark mode.
    val focusActionBg = pick({ SystemRoles.focusActionBg }) { if (it.isDark) it.lime else it.ink }
    val focusActionFg = pick({ SystemRoles.focusActionFg }) { if (it.isDark) palette.light.ink else it.lime }

    companion object {
        fun of(context: Context, prefs: ThemePrefs, today: LocalDate): WidgetColors {
            val palette = prefs.palette(context, today)
            return WidgetColors(palette, prefs.mode, system = palette.id == SystemPalette.ID)
        }

        val default = WidgetColors(Palettes.default, ThemeMode.System)
    }
}

internal val LocalWidgetColors = staticCompositionLocalOf { WidgetColors.default }

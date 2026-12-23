package com.atonal440.alongside.appearance

import android.content.Context
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.ui.theme.SystemPalette
import com.atonal440.alongside.ui.theme.ThemePalette
import com.atonal440.alongside.widget.AlongsideWidgets
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.LocalDate

enum class ThemeMode { Light, Dark, System }

/**
 * How the app looks: light, dark or follow the phone, and either the phone's own colors, one palette or a different
 * one for each weekday. Saved on this phone only (the PWA keeps its own copy of the same choices).
 */
data class ThemePrefs(
    val mode: ThemeMode = ThemeMode.System,
    /** True: the palette changes with the weekday ([week]). False: [fixedId] every day. */
    val cycle: Boolean = true,
    val fixedId: String = Palettes.default.id,
    /** Palette ids for Monday through Sunday. */
    val week: List<String> = Palettes.defaultWeek,
    /**
     * Whether the launcher icon takes the palette's colors. Off (the default) keeps the lavender icon. Changing the
     * icon swaps launcher entries, which some launchers answer by dropping a home-screen shortcut, so it is opt-in.
     */
    val matchIcon: Boolean = false,
    /** True: the phone's colors ([SystemPalette]) instead of a built-in palette; [cycle] is kept for switching back. */
    val systemColors: Boolean = false,
) {
    /** The palette to draw in on [day]. */
    fun palette(context: Context, day: LocalDate): ThemePalette =
        if (systemColors && SystemPalette.supported) SystemPalette.of(context) else paletteFor(day)

    /** The built-in palette for [day]; [palette] is the one to draw in. */
    fun paletteFor(day: LocalDate): ThemePalette =
        Palettes.byId(if (cycle) week.getOrNull(day.dayOfWeek.ordinal) else fixedId)

    /**
     * The palette the launcher icon should show on [day]. Icons are fixed images, so there is none in the phone's
     * colors; that choice keeps the lavender icon, which a launcher with themed icons on tints by itself.
     */
    fun iconPaletteFor(day: LocalDate): ThemePalette = if (matchIcon && !systemColors) paletteFor(day) else Palettes.default

    fun withDay(dayIndex: Int, paletteId: String): ThemePrefs =
        copy(week = week.mapIndexed { i, id -> if (i == dayIndex) paletteId else id })

    companion object {
        private const val PREFS = "alongside_theme"

        /** Builds prefs from stored values, repairing anything missing or unknown with the defaults. */
        fun from(mode: String?, cycle: Boolean, fixedId: String?, week: String?, matchIcon: Boolean, systemColors: Boolean = false): ThemePrefs {
            val known = Palettes.all.map { it.id }.toSet()
            val saved = week?.split(',').orEmpty()
            return ThemePrefs(
                mode = ThemeMode.entries.firstOrNull { it.name == mode } ?: ThemeMode.System,
                cycle = cycle,
                fixedId = fixedId?.takeIf { it in known } ?: Palettes.default.id,
                week = Palettes.defaultWeek.mapIndexed { i, fallback -> saved.getOrNull(i)?.takeIf { it in known } ?: fallback },
                matchIcon = matchIcon,
                systemColors = systemColors,
            )
        }

        fun load(context: Context): ThemePrefs {
            val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            return from(
                mode = p.getString("mode", null),
                cycle = p.getBoolean("cycle", true),
                fixedId = p.getString("fixed", null),
                week = p.getString("week", null),
                matchIcon = p.getBoolean("match_icon", false),
                // A backup can bring the choice to an older phone that has no such colors.
                systemColors = p.getBoolean("system_colors", false) && SystemPalette.supported,
            )
        }

        fun save(context: Context, prefs: ThemePrefs) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("mode", prefs.mode.name)
                .putBoolean("cycle", prefs.cycle)
                .putString("fixed", prefs.fixedId)
                .putString("week", prefs.week.joinToString(","))
                .putBoolean("match_icon", prefs.matchIcon)
                .putBoolean("system_colors", prefs.systemColors)
                .apply()
        }
    }
}

/** The live theme choices, shared by the activity, the settings screen and the icon switcher. */
object ThemeStore {
    private var flow: MutableStateFlow<ThemePrefs>? = null

    fun state(context: Context): StateFlow<ThemePrefs> = flow(context).asStateFlow()

    fun current(context: Context): ThemePrefs = flow(context).value

    fun update(context: Context, prefs: ThemePrefs) {
        ThemePrefs.save(context, prefs)
        val changed = flow(context).value != prefs
        flow(context).value = prefs
        // Widgets draw in the theme, so they redraw when it changes.
        if (changed) {
            val app = context.applicationContext
            CoroutineScope(SupervisorJob() + Dispatchers.Default).launch { AlongsideWidgets.updateAll(app) }
        }
    }

    @Synchronized
    private fun flow(context: Context): MutableStateFlow<ThemePrefs> =
        flow ?: MutableStateFlow(ThemePrefs.load(context.applicationContext)).also { flow = it }
}

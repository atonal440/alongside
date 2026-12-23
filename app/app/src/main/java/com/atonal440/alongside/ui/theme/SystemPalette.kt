package com.atonal440.alongside.ui.theme

import android.R.color as Sys
import android.content.Context
import android.os.Build
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.annotation.ColorRes
import androidx.annotation.RequiresApi
import androidx.compose.ui.graphics.Color
import com.atonal440.alongside.R

/**
 * One color role as Android color resources. [auto] is a resource that is [light] or [dark] depending on the phone's
 * mode, for the widgets; roles the widgets don't draw, or that are the same in both modes, leave it out.
 */
class SystemRole(@ColorRes val light: Int, @ColorRes val dark: Int = light, @ColorRes val auto: Int = light)

/**
 * The palette Android derives from the wallpaper (or the color picked in Wallpaper & style), mapped onto Alongside's
 * color roles. The number at the end of a system color is its darkness: 0 is white, 1000 is black.
 *
 * Primary action comes from the first accent and completion from the third. Both stay light enough for dark text, as in
 * the built-in palettes, because some of that text is shared between them. Urgent and planned keep the built-in
 * red and blue: they carry meaning, which a wallpaper must not change.
 */
@RequiresApi(Build.VERSION_CODES.S)
object SystemRoles {
    val ink = SystemRole(Sys.system_neutral1_900, Sys.system_neutral1_50, R.color.system_ink)
    val ground = SystemRole(Sys.system_neutral1_50, Sys.system_neutral1_900, R.color.system_ground)
    val surface = SystemRole(Sys.system_neutral1_10, Sys.system_neutral1_900)
    val card = SystemRole(Sys.system_neutral1_0, Sys.system_neutral1_800, R.color.system_card)
    val muted = SystemRole(Sys.system_neutral2_700, Sys.system_neutral2_200, R.color.system_muted)
    val line = SystemRole(Sys.system_neutral2_200, Sys.system_neutral2_600)
    val soft = SystemRole(Sys.system_neutral2_100, Sys.system_neutral2_700, R.color.system_soft)
    val surfaceHigh = SystemRole(Sys.system_accent2_100, Sys.system_accent2_700)
    val nav = SystemRole(Sys.system_neutral1_900, Sys.system_neutral2_800, R.color.system_nav)
    val navPill = SystemRole(Sys.system_accent1_700)
    val lavender = SystemRole(Sys.system_accent1_100, Sys.system_accent1_700)
    val focusBg = SystemRole(Sys.system_accent1_100, Sys.system_accent1_800, R.color.system_focus_bg)
    val focusAccent = SystemRole(Sys.system_accent1_600, Sys.system_accent1_200, R.color.system_focus_accent)
    val peach = SystemRole(Sys.system_accent1_300, Sys.system_accent1_200, R.color.system_peach)
    val onPeach = SystemRole(Sys.system_accent1_900)
    val peachContainer = SystemRole(Sys.system_accent2_100, Sys.system_accent2_700)
    val onPeachContainer = SystemRole(Sys.system_accent2_900, Sys.system_accent2_100)
    val lime = SystemRole(Sys.system_accent3_200)
    val limeContainer = SystemRole(Sys.system_accent3_100, Sys.system_accent3_700, R.color.system_lime_container)
    val onLimeContainer = SystemRole(Sys.system_accent3_900, Sys.system_accent3_100, R.color.system_on_lime_container)
    val segOff = SystemRole(Sys.system_neutral2_200, Sys.system_neutral2_600)
    val divider = SystemRole(Sys.system_neutral2_100, Sys.system_neutral2_700)
    val chipOnBg = SystemRole(Sys.system_neutral1_900, Sys.system_accent3_200)
    val chipOnFg = SystemRole(Sys.system_neutral1_10, Sys.system_accent3_900)
    val noteBg = SystemRole(Sys.system_accent2_800)
    val noteFg = SystemRole(Sys.system_neutral1_50)
    val noteAccent = SystemRole(Sys.system_accent1_200)
    val noteMuted = SystemRole(Sys.system_neutral2_200)
    val noteRule = SystemRole(Sys.system_neutral2_600)

    /** The Focus widget's complete button; the app has no such role. */
    val focusActionBg = SystemRole(Sys.system_neutral1_900, Sys.system_accent3_200, R.color.system_focus_action_bg)
    val focusActionFg = SystemRole(Sys.system_accent3_200, Sys.system_neutral1_900, R.color.system_focus_action_fg)
}

object SystemPalette {
    const val ID = "system"

    /** Android has offered these colors to apps since version 12. */
    @get:ChecksSdkIntAtLeast(api = Build.VERSION_CODES.S)
    val supported: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

    /** The phone's colors as they are now. They change with the wallpaper, so read them again rather than keep them. */
    @RequiresApi(Build.VERSION_CODES.S)
    fun of(context: Context) = ThemePalette(
        id = ID,
        name = "System colors",
        light = colors(context, dark = false),
        dark = colors(context, dark = true),
        iconBg = Color(context.getColor(Sys.system_accent1_100)),
        iconInk = Color(context.getColor(Sys.system_accent1_900)),
        iconAccent = Color(context.getColor(Sys.system_accent1_400)),
    )

    @RequiresApi(Build.VERSION_CODES.S)
    private fun colors(context: Context, dark: Boolean): AlongsideColors {
        fun c(role: SystemRole) = Color(context.getColor(if (dark) role.dark else role.light))
        val r = SystemRoles
        return Palettes.default.colors(dark).copy(
            ink = c(r.ink),
            ground = c(r.ground),
            surface = c(r.surface),
            card = c(r.card),
            muted = c(r.muted),
            line = c(r.line),
            soft = c(r.soft),
            surfaceHigh = c(r.surfaceHigh),
            nav = c(r.nav),
            navPill = c(r.navPill),
            lavender = c(r.lavender),
            focusBg = c(r.focusBg),
            focusAccent = c(r.focusAccent),
            peach = c(r.peach),
            onPeach = c(r.onPeach),
            peachContainer = c(r.peachContainer),
            onPeachContainer = c(r.onPeachContainer),
            lime = c(r.lime),
            limeContainer = c(r.limeContainer),
            onLimeContainer = c(r.onLimeContainer),
            segOff = c(r.segOff),
            divider = c(r.divider),
            chipOnBg = c(r.chipOnBg),
            chipOnFg = c(r.chipOnFg),
            noteBg = c(r.noteBg),
            noteFg = c(r.noteFg),
            noteAccent = c(r.noteAccent),
            noteMuted = c(r.noteMuted),
            noteRule = c(r.noteRule),
        )
    }
}

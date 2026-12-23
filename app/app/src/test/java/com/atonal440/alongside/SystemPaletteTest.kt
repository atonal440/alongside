package com.atonal440.alongside

import android.app.Application
import android.content.Context
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.ui.theme.AlongsideColors
import com.atonal440.alongside.ui.theme.SystemPalette
import com.atonal440.alongside.ui.theme.SystemRole
import com.atonal440.alongside.ui.theme.SystemRoles
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.LocalDate
import kotlin.math.max
import kotlin.math.min

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class SystemPaletteTest {
    private val context: Context get() = RuntimeEnvironment.getApplication()
    private val monday = LocalDate.of(2026, 12, 7)

    private val widgetRoles: List<SystemRole> = with(SystemRoles) {
        listOf(
            ink, ground, card, muted, soft, nav, focusBg, focusAccent, peach, onPeach, lime, limeContainer, onLimeContainer,
            focusActionBg, focusActionFg,
        )
    }

    @Test
    fun `the phone-following colors match the light set by day`() =
        widgetRoles.forEach { assertEquals(context.getColor(it.light), context.getColor(it.auto)) }

    @Test
    @Config(qualifiers = "night")
    fun `the phone-following colors match the dark set by night`() =
        widgetRoles.forEach { assertEquals(context.getColor(it.dark), context.getColor(it.auto)) }

    /** A system color's number fixes its lightness, so what is readable in one wallpaper's colors is in any other's. */
    @Test
    fun `text is readable on what it sits on`() {
        val p = SystemPalette.of(context)
        assertFalse(p.light.isDark)
        assertTrue(p.dark.isDark)
        listOf(p.light, p.dark).forEach { c -> pairs(c, p.light.ink).forEach { (name, fg, bg) ->
            val ratio = contrast(fg, bg)
            assertTrue("$name, dark=${c.isDark}: $ratio", ratio >= 4.5f)
        } }
    }

    private fun pairs(c: AlongsideColors, darkInk: Color) = listOf(
        Triple("ink on ground", c.ink, c.ground),
        Triple("ink on card", c.ink, c.card),
        Triple("ink on soft", c.ink, c.soft),
        Triple("ink on surfaceHigh", c.ink, c.surfaceHigh),
        Triple("ink on lavender", c.ink, c.lavender),
        Triple("ink on focusBg", c.ink, c.focusBg),
        Triple("muted on ground", c.muted, c.ground),
        Triple("muted on card", c.muted, c.card),
        Triple("muted on soft", c.muted, c.soft),
        Triple("muted on surfaceHigh", c.muted, c.surfaceHigh),
        Triple("focusAccent on card", c.focusAccent, c.card),
        Triple("focusAccent on focusBg", c.focusAccent, c.focusBg),
        Triple("onPeach on peach", c.onPeach, c.peach),
        Triple("onPeach on lime", c.onPeach, c.lime),
        Triple("ink on lime", darkInk, c.lime),
        Triple("onPeachContainer on peachContainer", c.onPeachContainer, c.peachContainer),
        Triple("onLimeContainer on limeContainer", c.onLimeContainer, c.limeContainer),
        Triple("chip", c.chipOnFg, c.chipOnBg),
        Triple("lime on navPill", c.lime, c.navPill),
        Triple("noteMuted on nav", c.noteMuted, c.nav),
        Triple("note", c.noteFg, c.noteBg),
        Triple("noteAccent on noteBg", c.noteAccent, c.noteBg),
        Triple("noteMuted on noteBg", c.noteMuted, c.noteBg),
    )

    private fun contrast(a: Color, b: Color): Float {
        val (x, y) = a.luminance() to b.luminance()
        return (max(x, y) + 0.05f) / (min(x, y) + 0.05f)
    }

    @Test
    fun `the choice is saved, and the weekly cycle is still there after it`() {
        ThemePrefs.save(context, ThemePrefs(systemColors = true))
        val saved = ThemePrefs.load(context)
        assertEquals(SystemPalette.ID, saved.palette(context, monday).id)
        assertEquals("sky", saved.copy(systemColors = false).palette(context, monday).id)
    }

    @Test
    @Config(sdk = [30])
    fun `phones without system colors keep the built-in palettes`() {
        ThemePrefs.save(context, ThemePrefs(systemColors = true))
        assertFalse(ThemePrefs.load(context).systemColors)
        assertEquals("sky", ThemePrefs(systemColors = true).palette(context, monday).id)
    }
}

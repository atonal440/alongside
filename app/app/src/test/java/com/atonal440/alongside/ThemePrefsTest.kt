package com.atonal440.alongside

import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.ui.theme.Palettes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.time.LocalDate

class ThemePrefsTest {
    private val monday = LocalDate.of(2026, 12, 7)
    private val sunday = LocalDate.of(2026, 12, 13)

    @Test
    fun `the weekly cycle picks the palette for the weekday, Monday first`() {
        val prefs = ThemePrefs()
        assertEquals("sky", prefs.paletteFor(monday).id)
        assertEquals("lavender", prefs.paletteFor(sunday).id)
    }

    @Test
    fun `one palette is used every day when the cycle is off`() {
        val prefs = ThemePrefs(cycle = false, fixedId = "moss")
        assertEquals("moss", prefs.paletteFor(monday).id)
        assertEquals("moss", prefs.paletteFor(sunday).id)
    }

    @Test
    fun `the icon palette falls back to lavender when matching is off`() {
        assertEquals("sky", ThemePrefs(matchIcon = true).iconPaletteFor(monday).id)
        assertEquals("lavender", ThemePrefs(matchIcon = false).iconPaletteFor(monday).id)
        assertEquals("lavender", ThemePrefs().iconPaletteFor(monday).id)
    }

    @Test
    fun `system colors keep the lavender icon`() {
        assertEquals("lavender", ThemePrefs(matchIcon = true, systemColors = true).iconPaletteFor(monday).id)
    }

    @Test
    fun `changing one day leaves the others alone`() {
        val prefs = ThemePrefs().withDay(2, "paper")
        assertEquals("paper", prefs.week[2])
        assertEquals(Palettes.defaultWeek.filterIndexed { i, _ -> i != 2 }, prefs.week.filterIndexed { i, _ -> i != 2 })
    }

    @Test
    fun `stored values are repaired with the defaults`() {
        val prefs = ThemePrefs.from(mode = "sepia", cycle = true, fixedId = "nope", week = "moss,bogus,tide", matchIcon = true)
        assertEquals(ThemeMode.System, prefs.mode)
        assertEquals("lavender", prefs.fixedId)
        assertEquals(listOf("moss", Palettes.defaultWeek[1], "tide") + Palettes.defaultWeek.drop(3), prefs.week)
    }

    @Test
    fun `every palette has distinct ids and both color sets`() {
        assertEquals(7, Palettes.all.map { it.id }.toSet().size)
        Palettes.all.forEach { assertFalse(it.light.isDark); assertEquals(true, it.dark.isDark) }
        Palettes.defaultWeek.forEach { id -> assertEquals(id, Palettes.byId(id).id) }
    }
}

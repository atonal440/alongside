package com.atonal440.alongside

import androidx.glance.color.DayNightColorProvider
import com.atonal440.alongside.appearance.ThemeMode
import com.atonal440.alongside.appearance.ThemePrefs
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.widget.WidgetColors
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate

class WidgetColorsTest {
    private val monday = LocalDate.of(2026, 12, 7)
    private val sunday = LocalDate.of(2026, 12, 13)

    @Test
    fun `widgets take the weekday palette`() {
        assertEquals("sky", WidgetColors.of(ThemePrefs(), monday).palette.id)
        assertEquals("lavender", WidgetColors.of(ThemePrefs(), sunday).palette.id)
        assertEquals("moss", WidgetColors.of(ThemePrefs(cycle = false, fixedId = "moss"), monday).palette.id)
    }

    @Test
    fun `following the phone gives both light and dark values`() {
        val c = WidgetColors.of(ThemePrefs(cycle = false, fixedId = "moss"), monday)
        val ground = c.ground as DayNightColorProvider
        assertEquals(Palettes.byId("moss").light.ground, ground.day)
        assertEquals(Palettes.byId("moss").dark.ground, ground.night)
    }

    @Test
    fun `a chosen mode pins both values`() {
        val dark = WidgetColors.of(ThemePrefs(mode = ThemeMode.Dark, cycle = false, fixedId = "moss"), monday).ground as DayNightColorProvider
        assertEquals(Palettes.byId("moss").dark.ground, dark.day)
        assertEquals(Palettes.byId("moss").dark.ground, dark.night)
        val light = WidgetColors.of(ThemePrefs(mode = ThemeMode.Light, cycle = false, fixedId = "moss"), monday).ground as DayNightColorProvider
        assertEquals(Palettes.byId("moss").light.ground, light.night)
    }
}

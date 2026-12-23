package com.atonal440.alongside.screenshots

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.atonal440.alongside.ui.theme.AlongsideColors
import com.atonal440.alongside.ui.theme.AlongsideTheme
import com.atonal440.alongside.ui.theme.DarkPalette
import com.atonal440.alongside.ui.theme.LightPalette
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Palettes
import com.atonal440.alongside.ui.theme.SystemPalette
import com.atonal440.alongside.ui.theme.ThemePalette
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Renders the main screens to PNGs on the JVM (Robolectric native graphics, no emulator).
 * Nothing is written unless Roborazzi is asked to: see docs/android/screenshots.md.
 *
 * Output: app/app/build/screenshots/<theme>/<screen>.png
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w392dp-h852dp-420dpi", application = android.app.Application::class)
class ScreenshotTest {
    @get:Rule val rule = createComposeRule()

    @Before fun onlyWhenAsked() = assumeTrue("run with -Proborazzi.test.record=true", System.getProperty("alongside.screenshots") == "1")

    private class Look(val case: ScreenCase, val dark: Boolean, val palette: AlongsideColors?, val theme: ThemePalette)

    private var look by mutableStateOf<Look?>(null)
    private var started = false

    // The compose rule allows one setContent per test, so the content follows `look` instead.
    private fun render(dir: String, case: ScreenCase, dark: Boolean, palette: AlongsideColors?, theme: ThemePalette = Palettes.default) {
        if (!started) {
            started = true
            rule.setContent {
                look?.let { l ->
                    AlongsideTheme(darkTheme = l.dark, themePalette = l.theme, expressive = true, paletteOverride = l.palette) {
                        Box(Modifier.fillMaxSize().background(LocalColors.current.ground)) { l.case.content() }
                    }
                }
            }
        }
        look = Look(case, dark, palette, theme)
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/screenshots/$dir/${case.name}.png")
    }

    @Test fun lightScreens() = screenCases.forEach { render("light", it, dark = false, palette = null) }

    @Test fun darkScreens() = screenCases.forEach { render("dark", it, dark = true, palette = null) }

    /** The phone's own colors; on the JVM those are Android's default blue. */
    @Test fun systemColors() {
        val theme = SystemPalette.of(RuntimeEnvironment.getApplication())
        for (dark in listOf(false, true)) screenCases.forEach { render(if (dark) "system-dark" else "system-light", it, dark, palette = null, theme = theme) }
    }

    /**
     * Renders every screen under each palette in the JSON file named by -Palettes / ALONGSIDE_PALETTES:
     * { "monday": { "light": { "peach": "#FF7A38", ... }, "dark": { ... } }, ... }
     * Fields are AlongsideColors property names; unspecified ones keep the built-in value.
     */
    @Test fun palettes() {
        val path = System.getProperty("alongside.palettes") ?: System.getenv("ALONGSIDE_PALETTES")
        assumeTrue("set ALONGSIDE_PALETTES to a palettes JSON file", !path.isNullOrBlank())
        val root = Json.parseToJsonElement(File(path!!).readText()).jsonObject
        for ((name, modes) in root) {
            val safe = name.replace(Regex("[^A-Za-z0-9_.-]"), "_")
            for ((mode, overrides) in modes.jsonObject) {
                require(mode == "light" || mode == "dark") { "palette '$name': mode must be light or dark, got '$mode'" }
                val dark = mode == "dark"
                val palette = (if (dark) DarkPalette else LightPalette).withOverrides(name, mode, overrides.jsonObject)
                screenCases.forEach { render("palettes/$safe-$mode", it, dark, palette) }
            }
        }
    }
}

/** #RRGGBB, or #AARRGGBB (Android order). */
private fun hex(s: String): Color {
    val h = s.removePrefix("#")
    require(h.length == 6 || h.length == 8) { "colour '$s' must be #RRGGBB or #AARRGGBB" }
    val v = h.toLong(16)
    return Color(if (h.length == 6) (0xFF000000 or v).toInt() else v.toInt())
}

private val colorKeys = setOf(
    "ink", "ground", "surface", "card", "muted", "line", "soft", "surfaceHigh", "nav", "navPill", "lavender",
    "focusBg", "focusAccent", "peach", "onPeach", "peachContainer", "onPeachContainer", "lime", "limeContainer",
    "onLimeContainer", "urgentBg", "urgentFg", "planBg", "planFg", "segOff", "divider", "chipOnBg", "chipOnFg",
    "noteBg", "noteFg", "noteAccent", "noteMuted", "noteRule", "scrim",
)

private fun AlongsideColors.withOverrides(name: String, mode: String, o: JsonObject): AlongsideColors {
    val unknown = o.keys - colorKeys
    require(unknown.isEmpty()) { "palette '$name' $mode: unknown colour keys $unknown" }
    fun pick(key: String, current: Color) = o[key]?.jsonPrimitive?.content?.let(::hex) ?: current
    return AlongsideColors(
        ink = pick("ink", ink), ground = pick("ground", ground), surface = pick("surface", surface),
        card = pick("card", card), muted = pick("muted", muted), line = pick("line", line),
        soft = pick("soft", soft), surfaceHigh = pick("surfaceHigh", surfaceHigh), nav = pick("nav", nav),
        navPill = pick("navPill", navPill), lavender = pick("lavender", lavender),
        focusBg = pick("focusBg", focusBg), focusAccent = pick("focusAccent", focusAccent),
        peach = pick("peach", peach), onPeach = pick("onPeach", onPeach),
        peachContainer = pick("peachContainer", peachContainer),
        onPeachContainer = pick("onPeachContainer", onPeachContainer), lime = pick("lime", lime),
        limeContainer = pick("limeContainer", limeContainer), onLimeContainer = pick("onLimeContainer", onLimeContainer),
        urgentBg = pick("urgentBg", urgentBg), urgentFg = pick("urgentFg", urgentFg),
        planBg = pick("planBg", planBg), planFg = pick("planFg", planFg), segOff = pick("segOff", segOff),
        divider = pick("divider", divider), chipOnBg = pick("chipOnBg", chipOnBg), chipOnFg = pick("chipOnFg", chipOnFg),
        noteBg = pick("noteBg", noteBg), noteFg = pick("noteFg", noteFg), noteAccent = pick("noteAccent", noteAccent),
        noteMuted = pick("noteMuted", noteMuted), noteRule = pick("noteRule", noteRule),
        scrim = pick("scrim", scrim), isDark = isDark,
    )
}

package com.atonal440.alongside.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.R

/**
 * Alongside's expressive palette: deep ink on cool lavender ground, vibrant peach for primary
 * action, lush violet for secondary/focus containment, and electric lime for completion.
 */
@Immutable
data class AlongsideColors(
    val ink: Color,
    val ground: Color,
    val surface: Color,
    val card: Color,
    val muted: Color,
    val line: Color,
    val soft: Color,
    val surfaceHigh: Color,
    val nav: Color,
    val navPill: Color,
    val lavender: Color,
    val focusBg: Color,
    val focusAccent: Color,
    val peach: Color,
    val onPeach: Color,
    val peachContainer: Color,
    val onPeachContainer: Color,
    val lime: Color,
    val limeContainer: Color,
    val onLimeContainer: Color,
    val urgentBg: Color,
    val urgentFg: Color,
    val planBg: Color,
    val planFg: Color,
    val segOff: Color,
    val divider: Color,
    val chipOnBg: Color,
    val chipOnFg: Color,
    val noteBg: Color,
    val noteFg: Color,
    val noteAccent: Color,
    val noteMuted: Color,
    val noteRule: Color,
    val scrim: Color,
    val isDark: Boolean,
)

val LightPalette = AlongsideColors(
    ink = Color(0xFF1C1736),
    ground = Color(0xFFF4F2FB),
    surface = Color(0xFFFAF8FF),
    card = Color(0xFFFFFFFF),
    muted = Color(0xFF5A557D),
    line = Color(0xFFD0C9EA),
    soft = Color(0xFFEBE6FA),
    surfaceHigh = Color(0xFFE2DBF6),
    nav = Color(0xFF1F1A3B),
    navPill = Color(0xFF3A3269),
    lavender = Color(0xFFD6CCFF),
    focusBg = Color(0xFFE7E0FF),
    focusAccent = Color(0xFF5944C6),
    peach = Color(0xFFFF7A38),
    onPeach = Color(0xFF1C1736),
    peachContainer = Color(0xFFFFE2D1),
    onPeachContainer = Color(0xFF5B1F00),
    lime = Color(0xFFB8EC5C),
    limeContainer = Color(0xFFDDF9A5),
    onLimeContainer = Color(0xFF1A2900),
    urgentBg = Color(0xFFFFD8C8),
    urgentFg = Color(0xFF8C2708),
    planBg = Color(0xFFD7E9FF),
    planFg = Color(0xFF123663),
    segOff = Color(0xFFD7D1EE),
    divider = Color(0xFFEAE5F7),
    chipOnBg = Color(0xFF1C1736),
    chipOnFg = Color(0xFFFAF8FF),
    noteBg = Color(0xFF1F1A3B),
    noteFg = Color(0xFFF5F2FF),
    noteAccent = Color(0xFFFFA876),
    noteMuted = Color(0xFFBDB6E3),
    noteRule = Color(0xFF4C447E),
    scrim = Color(0x731C1736),
    isDark = false,
)

val DarkPalette = AlongsideColors(
    ink = Color(0xFFF4F1FF),
    ground = Color(0xFF14122B),
    surface = Color(0xFF1B1836),
    card = Color(0xFF231F42),
    muted = Color(0xFFBBB4E0),
    line = Color(0xFF474078),
    soft = Color(0xFF2A254D),
    surfaceHigh = Color(0xFF332D5C),
    nav = Color(0xFF28234A),
    navPill = Color(0xFF4E4296),
    lavender = Color(0xFF3E3578),
    focusBg = Color(0xFF322A63),
    focusAccent = Color(0xFFCBBFFF),
    peach = Color(0xFFFF8C52),
    onPeach = Color(0xFF1C1736),
    peachContainer = Color(0xFF5F280C),
    onPeachContainer = Color(0xFFFFDEC9),
    lime = Color(0xFFC2F06C),
    limeContainer = Color(0xFF2F4704),
    onLimeContainer = Color(0xFFDDF9A5),
    urgentBg = Color(0xFF5E252C),
    urgentFg = Color(0xFFFFD8D0),
    planBg = Color(0xFF1E3966),
    planFg = Color(0xFFCFE4FF),
    segOff = Color(0xFF463F75),
    divider = Color(0xFF322C59),
    chipOnBg = Color(0xFFC2F06C),
    chipOnFg = Color(0xFF1C1736),
    noteBg = Color(0xFF2E2857),
    noteFg = Color(0xFFF4F1FF),
    noteAccent = Color(0xFFFFAD7D),
    noteMuted = Color(0xFFBEB7E5),
    noteRule = Color(0xFF524A87),
    scrim = Color(0xA6070512),
    isDark = true,
)

val LocalColors = staticCompositionLocalOf { LightPalette }

@OptIn(ExperimentalTextApi::class)
private fun figtree(weight: Int) = Font(
    R.font.figtree,
    FontWeight(weight),
    variationSettings = FontVariation.Settings(FontVariation.weight(weight)),
)

@OptIn(ExperimentalTextApi::class)
private fun bricolage(weight: Int, opsz: Float = 36f) = Font(
    R.font.bricolage_grotesque,
    FontWeight(weight),
    variationSettings = FontVariation.Settings(
        FontVariation.weight(weight),
        FontVariation.Setting("opsz", opsz),
    ),
)

val Figtree = FontFamily(figtree(400), figtree(500), figtree(600), figtree(700))
val Bricolage = FontFamily(bricolage(500, 24f), bricolage(600, 32f), bricolage(700, 42f), bricolage(800, 48f))

/** Type roles used across screens, tuned for expressive hierarchy and optical contrast. */
object Type {
    val heroNumeral = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 34.sp,
        lineHeight = 36.sp,
        letterSpacing = (-0.8).sp,
        fontFeatureSettings = "tnum",
    )
    val display = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 31.sp,
        lineHeight = 34.sp,
        letterSpacing = (-0.6).sp,
    )
    val title = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 32.sp,
        lineHeight = 35.sp,
        letterSpacing = (-0.6).sp,
    )
    val sheetTitle = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 26.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.4).sp,
    )
    val note = TextStyle(
        fontFamily = Bricolage,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp,
        letterSpacing = (-0.2).sp,
    )
    val body = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Medium,
        fontSize = 15.sp,
        lineHeight = 21.sp,
    )
    val rowTitle = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 16.sp,
        lineHeight = 21.sp,
        letterSpacing = (-0.1).sp,
    )
    val label = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 16.sp,
    )
    val meta = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Medium,
        fontSize = 12.5.sp,
        lineHeight = 16.sp,
        fontFeatureSettings = "tnum",
    )
    val tag = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 12.sp,
        lineHeight = 14.sp,
        fontFeatureSettings = "tnum",
    )
    val section = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 12.sp,
        lineHeight = 14.sp,
        letterSpacing = 1.0.sp,
    )
    val button = TextStyle(
        fontFamily = Figtree,
        fontWeight = FontWeight.Bold,
        fontSize = 15.5.sp,
        lineHeight = 18.sp,
    )
}

private val ExpressiveShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(14.dp),
    medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(28.dp),
    extraLarge = RoundedCornerShape(36.dp),
)

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
private fun alongsideTypography(): Typography {
    val base = Typography()
    return Typography(
        displayLarge = base.displayLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-1.0).sp),
        displayMedium = base.displayMedium.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-0.8).sp),
        displaySmall = Type.display,
        headlineLarge = Type.title,
        headlineMedium = Type.sheetTitle,
        headlineSmall = base.headlineSmall.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-0.3).sp),
        titleLarge = base.titleLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, letterSpacing = (-0.2).sp),
        titleMedium = Type.rowTitle,
        titleSmall = base.titleSmall.copy(fontFamily = Figtree, fontWeight = FontWeight.Bold),
        bodyLarge = Type.body,
        bodyMedium = base.bodyMedium.copy(fontFamily = Figtree, fontWeight = FontWeight.Medium),
        bodySmall = Type.meta,
        labelLarge = Type.label.copy(fontWeight = FontWeight.Bold),
        labelMedium = Type.tag,
        labelSmall = Type.section,
        displayLargeEmphasized = base.displayLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, letterSpacing = (-1.2).sp),
        displayMediumEmphasized = base.displayMedium.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, letterSpacing = (-1.0).sp),
        displaySmallEmphasized = Type.display.copy(fontWeight = FontWeight.ExtraBold),
        headlineLargeEmphasized = Type.title.copy(fontWeight = FontWeight.ExtraBold),
        headlineMediumEmphasized = Type.sheetTitle.copy(fontWeight = FontWeight.ExtraBold),
        headlineSmallEmphasized = base.headlineSmall.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, letterSpacing = (-0.4).sp),
        titleLargeEmphasized = base.titleLarge.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold),
        titleMediumEmphasized = Type.rowTitle.copy(fontWeight = FontWeight.Bold),
        titleSmallEmphasized = base.titleSmall.copy(fontFamily = Figtree, fontWeight = FontWeight.Bold),
        bodyLargeEmphasized = Type.body.copy(fontWeight = FontWeight.SemiBold),
        bodyMediumEmphasized = base.bodyMedium.copy(fontFamily = Figtree, fontWeight = FontWeight.SemiBold),
        bodySmallEmphasized = Type.meta.copy(fontWeight = FontWeight.SemiBold),
        labelLargeEmphasized = Type.button,
        labelMediumEmphasized = Type.tag,
        labelSmallEmphasized = Type.section,
    )
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun AlongsideTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    expressive: Boolean = true,
    /** Overrides the built-in palette; used by screenshot tests to try alternatives. */
    paletteOverride: AlongsideColors? = null,
    content: @Composable () -> Unit,
) {
    val palette = paletteOverride?.copy(isDark = darkTheme) ?: if (darkTheme) DarkPalette else LightPalette
    val scheme = if (darkTheme) {
        darkColorScheme(
            primary = palette.peach,
            onPrimary = palette.onPeach,
            primaryContainer = palette.peachContainer,
            onPrimaryContainer = palette.onPeachContainer,
            secondary = palette.focusAccent,
            onSecondary = Color(0xFF1C1736),
            secondaryContainer = palette.lavender,
            onSecondaryContainer = palette.ink,
            tertiary = palette.lime,
            onTertiary = Color(0xFF1A2900),
            tertiaryContainer = palette.limeContainer,
            onTertiaryContainer = palette.onLimeContainer,
            error = Color(0xFFFFB4A8),
            onError = Color(0xFF5E1610),
            errorContainer = palette.urgentBg,
            onErrorContainer = palette.urgentFg,
            background = palette.ground,
            onBackground = palette.ink,
            surface = palette.surface,
            onSurface = palette.ink,
            surfaceVariant = palette.soft,
            onSurfaceVariant = palette.muted,
            surfaceContainerLowest = Color(0xFF100E23),
            surfaceContainerLow = palette.surface,
            surfaceContainer = palette.card,
            surfaceContainerHigh = palette.soft,
            surfaceContainerHighest = palette.surfaceHigh,
            inverseSurface = palette.ink,
            inverseOnSurface = palette.ground,
            inversePrimary = palette.lime,
            outline = palette.line,
            outlineVariant = palette.divider,
            scrim = palette.scrim,
        )
    } else {
        lightColorScheme(
            primary = palette.peach,
            onPrimary = palette.onPeach,
            primaryContainer = palette.peachContainer,
            onPrimaryContainer = palette.onPeachContainer,
            secondary = palette.focusAccent,
            onSecondary = Color(0xFFFFFFFF),
            secondaryContainer = palette.lavender,
            onSecondaryContainer = palette.ink,
            tertiary = Color(0xFF466B00),
            onTertiary = Color(0xFFFFFFFF),
            tertiaryContainer = palette.limeContainer,
            onTertiaryContainer = palette.onLimeContainer,
            error = palette.urgentFg,
            onError = Color(0xFFFFFFFF),
            errorContainer = palette.urgentBg,
            onErrorContainer = palette.urgentFg,
            background = palette.ground,
            onBackground = palette.ink,
            surface = palette.surface,
            onSurface = palette.ink,
            surfaceVariant = palette.soft,
            onSurfaceVariant = palette.muted,
            surfaceContainerLowest = palette.card,
            surfaceContainerLow = palette.surface,
            surfaceContainer = palette.soft,
            surfaceContainerHigh = palette.surfaceHigh,
            surfaceContainerHighest = palette.lavender,
            inverseSurface = palette.ink,
            inverseOnSurface = palette.surface,
            inversePrimary = palette.lime,
            outline = palette.line,
            outlineVariant = palette.divider,
            scrim = palette.scrim,
        )
    }
    val typography = alongsideTypography()
    CompositionLocalProvider(LocalColors provides palette) {
        if (expressive) {
            MaterialExpressiveTheme(
                colorScheme = scheme,
                typography = typography,
                shapes = ExpressiveShapes,
                motionScheme = MotionScheme.expressive(),
                content = content,
            )
        } else {
            MaterialTheme(
                colorScheme = scheme,
                typography = typography,
                shapes = ExpressiveShapes,
                content = content,
            )
        }
    }
}

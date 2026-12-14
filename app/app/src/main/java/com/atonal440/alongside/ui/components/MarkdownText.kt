package com.atonal440.alongside.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.atonal440.alongside.domain.ExtractedLink
import com.atonal440.alongside.domain.extractLinks
import com.atonal440.alongside.domain.isSafeUrl
import com.atonal440.alongside.domain.normalizeLinkDestination
import com.atonal440.alongside.domain.normalizeMarkdown
import com.atonal440.alongside.domain.parseMarkdownTree
import com.atonal440.alongside.ui.theme.Bricolage
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.MarkdownTokenTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.ast.getTextInNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMTokenTypes

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MarkdownText(
    markdown: String,
    modifier: Modifier = Modifier,
    textColor: Color = LocalColors.current.ink,
    mutedColor: Color = LocalColors.current.muted,
    linkColor: Color = LocalColors.current.focusAccent,
    codeBg: Color = LocalColors.current.soft,
    quoteBarColor: Color = LocalColors.current.focusAccent,
    baseStyle: TextStyle = Type.body,
    showLinkChips: Boolean = true,
) {
    val c = LocalColors.current
    val uriHandler = LocalUriHandler.current
    val parsed = remember(markdown) {
        if (markdown.isBlank()) null else {
            val normalized = normalizeMarkdown(markdown)
            val tree = parseMarkdownTree(normalized)
            Triple(normalized, tree, extractLinks(tree, normalized))
        }
    } ?: return

    val (source, root, links) = parsed

    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                RenderBlocks(root.children, source, textColor, mutedColor, linkColor, codeBg, quoteBarColor, baseStyle, uriHandler, indent = 0)
            }
        }
        if (showLinkChips && links.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                links.forEach { link ->
                    LinkChip(
                        link = link,
                        containerColor = c.soft,
                        contentColor = c.ink,
                        mutedColor = c.muted,
                        borderColor = c.line.copy(alpha = 0.6f),
                        accentColor = linkColor,
                        onClick = { openUrlSafe(uriHandler, link.url) },
                    )
                }
            }
        }
    }
}

@Composable
private fun RenderBlocks(
    nodes: List<ASTNode>,
    source: String,
    textColor: Color,
    mutedColor: Color,
    linkColor: Color,
    codeBg: Color,
    quoteBarColor: Color,
    baseStyle: TextStyle,
    uriHandler: UriHandler,
    indent: Int,
) {
    for (node in nodes) {
        when (node.type) {
            MarkdownElementTypes.ATX_1, MarkdownElementTypes.SETEXT_1 ->
                HeadingNode(node, 1, source, textColor, linkColor, codeBg, baseStyle, uriHandler)
            MarkdownElementTypes.ATX_2, MarkdownElementTypes.SETEXT_2 ->
                HeadingNode(node, 2, source, textColor, linkColor, codeBg, baseStyle, uriHandler)
            MarkdownElementTypes.ATX_3, MarkdownElementTypes.ATX_4, MarkdownElementTypes.ATX_5, MarkdownElementTypes.ATX_6 ->
                HeadingNode(node, 3, source, textColor, linkColor, codeBg, baseStyle, uriHandler)
            MarkdownElementTypes.PARAGRAPH -> {
                val text = remember(node, source, baseStyle, linkColor, codeBg) {
                    buildInlineAnnotatedString(node, source, baseStyle, linkColor, codeBg, uriHandler)
                }
                if (text.isNotEmpty()) Text(text = text, style = baseStyle, color = textColor)
            }
            MarkdownElementTypes.UNORDERED_LIST, MarkdownElementTypes.ORDERED_LIST -> {
                val ordered = node.type == MarkdownElementTypes.ORDERED_LIST
                var itemNumber = 1
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (child in node.children) {
                        if (child.type != MarkdownElementTypes.LIST_ITEM) continue
                        val marker = child.children.firstOrNull { it.type == MarkdownTokenTypes.LIST_NUMBER }
                            ?.getTextInNode(source)?.toString()?.trim()?.trimEnd('.', ')')?.toIntOrNull()
                        val displayNum = marker ?: itemNumber
                        itemNumber = displayNum + 1
                        ListItemNode(child, ordered, displayNum, indent, source, textColor, mutedColor, linkColor, codeBg, quoteBarColor, baseStyle, uriHandler)
                    }
                }
            }
            MarkdownElementTypes.BLOCK_QUOTE -> {
                val inner = node.children.filter { it.type != MarkdownTokenTypes.BLOCK_QUOTE && it.type != MarkdownTokenTypes.WHITE_SPACE && it.type != MarkdownTokenTypes.EOL }
                Box(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(codeBg.copy(alpha = 0.55f))
                        .drawBehind {
                            drawRoundRect(
                                color = quoteBarColor,
                                topLeft = Offset(0f, 6.dp.toPx()),
                                size = Size(3.5.dp.toPx(), (size.height - 12.dp.toPx()).coerceAtLeast(0f)),
                                cornerRadius = CornerRadius(2.dp.toPx(), 2.dp.toPx()),
                            )
                        }
                        .padding(start = 14.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        RenderBlocks(inner, source, textColor.copy(alpha = 0.92f), mutedColor, linkColor, codeBg, quoteBarColor, baseStyle, uriHandler, indent)
                    }
                }
            }
            MarkdownElementTypes.CODE_FENCE, MarkdownElementTypes.CODE_BLOCK -> {
                val lang = node.children.firstOrNull { it.type == MarkdownTokenTypes.FENCE_LANG }
                    ?.getTextInNode(source)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
                val code = extractCodeText(node, source)
                Surface(shape = RoundedCornerShape(16.dp), color = codeBg, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        lang?.let { Text(it.uppercase(), style = Type.section, color = mutedColor) }
                        Text(
                            text = code,
                            style = baseStyle.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 19.sp),
                            color = textColor,
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                        )
                    }
                }
            }
            MarkdownTokenTypes.HORIZONTAL_RULE -> {
                HorizontalDivider(color = mutedColor.copy(alpha = 0.25f), thickness = 1.dp)
            }
            else -> {
                // Fallback for GFM tables or raw blocks so LLM output never disappears silently.
                if (node.type == GFMElementTypes.TABLE || node.type == MarkdownElementTypes.HTML_BLOCK) {
                    val raw = node.getTextInNode(source).toString().trim()
                    if (raw.isNotEmpty()) {
                        Text(raw, style = baseStyle.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp), color = textColor)
                    }
                }
            }
        }
    }
}

@Composable
private fun HeadingNode(
    node: ASTNode,
    level: Int,
    source: String,
    textColor: Color,
    linkColor: Color,
    codeBg: Color,
    baseStyle: TextStyle,
    uriHandler: UriHandler,
) {
    val contentNode = node.children.firstOrNull {
        it.type == MarkdownTokenTypes.ATX_CONTENT || it.type == MarkdownTokenTypes.SETEXT_CONTENT
    } ?: node
    val style = when (level) {
        1 -> baseStyle.copy(fontFamily = Bricolage, fontWeight = FontWeight.ExtraBold, fontSize = 21.sp, lineHeight = 26.sp)
        2 -> baseStyle.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, fontSize = 18.sp, lineHeight = 23.sp)
        else -> baseStyle.copy(fontFamily = Bricolage, fontWeight = FontWeight.Bold, fontSize = 16.sp, lineHeight = 21.sp)
    }
    val text = remember(contentNode, source, style, linkColor, codeBg) {
        buildInlineAnnotatedString(contentNode, source, style, linkColor, codeBg, uriHandler)
    }
    if (text.isNotEmpty()) Text(text = text, style = style, color = textColor)
}

@Composable
private fun ListItemNode(
    item: ASTNode,
    ordered: Boolean,
    number: Int,
    indent: Int,
    source: String,
    textColor: Color,
    mutedColor: Color,
    linkColor: Color,
    codeBg: Color,
    quoteBarColor: Color,
    baseStyle: TextStyle,
    uriHandler: UriHandler,
) {
    val checkbox = item.children.firstOrNull { it.type == GFMTokenTypes.CHECK_BOX }?.getTextInNode(source)?.toString()
    val checked = checkbox?.let { it.contains('x', ignoreCase = true) }
    val itemStyle = if (checked == true) baseStyle.copy(textDecoration = TextDecoration.LineThrough) else baseStyle
    val itemColor = if (checked == true) mutedColor else textColor
    val contentNodes = item.children.filter {
        it.type != MarkdownTokenTypes.LIST_BULLET &&
            it.type != MarkdownTokenTypes.LIST_NUMBER &&
            it.type != GFMTokenTypes.CHECK_BOX &&
            it.type != MarkdownTokenTypes.WHITE_SPACE &&
            it.type != MarkdownTokenTypes.EOL
    }
    Row(
        modifier = Modifier.padding(start = (indent * 16).dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top,
    ) {
        if (ordered) {
            Text(
                "$number.",
                style = baseStyle.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
                color = mutedColor,
            )
        } else {
            Box(
                Modifier
                    .padding(top = 8.dp, start = 4.dp)
                    .size(5.5.dp)
                    .clip(CircleShape)
                    .background(mutedColor),
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            RenderBlocks(contentNodes, source, itemColor, mutedColor, linkColor, codeBg, quoteBarColor, itemStyle, uriHandler, indent + 1)
        }
    }
}

private fun extractCodeText(node: ASTNode, source: String): String {
    val lines = node.children.filter {
        it.type == MarkdownTokenTypes.CODE_FENCE_CONTENT ||
            it.type == MarkdownTokenTypes.CODE_LINE ||
            it.type == MarkdownTokenTypes.EOL
    }
    return lines.joinToString("") { it.getTextInNode(source).toString() }.trim('\n')
}

private fun buildInlineAnnotatedString(
    root: ASTNode,
    source: String,
    baseStyle: TextStyle,
    linkColor: Color,
    codeBg: Color,
    uriHandler: UriHandler,
): AnnotatedString = buildAnnotatedString {
    fun AnnotatedString.Builder.appendNode(node: ASTNode) {
        when (node.type) {
            MarkdownElementTypes.STRONG -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                node.children.filter { it.type != MarkdownTokenTypes.EMPH }.forEach { appendNode(it) }
            }
            MarkdownElementTypes.EMPH -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                node.children.filter { it.type != MarkdownTokenTypes.EMPH }.forEach { appendNode(it) }
            }
            GFMElementTypes.STRIKETHROUGH -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                node.children.filter { it.type != GFMTokenTypes.TILDE }.forEach { appendNode(it) }
            }
            MarkdownElementTypes.CODE_SPAN -> {
                val code = node.getTextInNode(source).toString().trim('`').trim()
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = baseStyle.fontSize * 0.9f, background = codeBg)) {
                    append(code)
                }
            }
            MarkdownElementTypes.INLINE_LINK -> {
                val dest = node.children.firstOrNull { it.type == MarkdownElementTypes.LINK_DESTINATION }
                    ?.getTextInNode(source)?.toString()
                val labelNode = node.children.firstOrNull { it.type == MarkdownElementTypes.LINK_TEXT }
                val safeUrl = dest?.let(::normalizeLinkDestination)
                if (safeUrl != null) {
                    val annotation = LinkAnnotation.Url(
                        url = safeUrl,
                        styles = TextLinkStyles(SpanStyle(color = linkColor, fontWeight = FontWeight.SemiBold, textDecoration = TextDecoration.Underline)),
                        linkInteractionListener = { openUrlSafe(uriHandler, safeUrl) },
                    )
                    withLink(annotation) {
                        if (labelNode != null) {
                            labelNode.children.filter { it.type != MarkdownTokenTypes.LBRACKET && it.type != MarkdownTokenTypes.RBRACKET }
                                .forEach { appendNode(it) }
                        } else {
                            append(safeUrl)
                        }
                    }
                } else if (labelNode != null) {
                    labelNode.children.filter { it.type != MarkdownTokenTypes.LBRACKET && it.type != MarkdownTokenTypes.RBRACKET }
                        .forEach { appendNode(it) }
                }
            }
            MarkdownElementTypes.AUTOLINK, GFMTokenTypes.GFM_AUTOLINK -> {
                val raw = node.getTextInNode(source).toString()
                val display = raw.removePrefix("<").removeSuffix(">")
                val safeUrl = normalizeLinkDestination(raw)
                if (safeUrl != null) {
                    val annotation = LinkAnnotation.Url(
                        url = safeUrl,
                        styles = TextLinkStyles(SpanStyle(color = linkColor, fontWeight = FontWeight.SemiBold, textDecoration = TextDecoration.Underline)),
                        linkInteractionListener = { openUrlSafe(uriHandler, safeUrl) },
                    )
                    withLink(annotation) { append(display) }
                } else {
                    append(display)
                }
            }
            MarkdownTokenTypes.HARD_LINE_BREAK, MarkdownTokenTypes.EOL -> append('\n')
            MarkdownTokenTypes.ATX_CONTENT, MarkdownTokenTypes.SETEXT_CONTENT -> {
                val raw = node.getTextInNode(source).toString()
                if (node.children.isEmpty()) {
                    append(raw.trim().trimEnd('#').trim())
                } else {
                    node.children.forEach { appendNode(it) }
                }
            }
            else -> {
                if (node.children.isEmpty()) {
                    val text = node.getTextInNode(source).toString()
                    // Strip single backslash escapes (e.g. \* -> *)
                    if (text.length == 2 && text[0] == '\\') append(text[1]) else append(text)
                } else {
                    node.children.forEach { appendNode(it) }
                }
            }
        }
    }

    appendNode(root)
}

@Composable
private fun LinkChip(
    link: ExtractedLink,
    containerColor: Color,
    contentColor: Color,
    mutedColor: Color,
    borderColor: Color,
    accentColor: Color,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(14.dp),
        color = containerColor,
        border = BorderStroke(1.dp, borderColor),
    ) {
        Row(
            Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(AppIcons.ExternalLink, null, Modifier.size(14.dp), tint = accentColor)
            Text(
                text = link.label,
                style = Type.tag,
                color = contentColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 220.dp),
            )
            if (link.displayHost.isNotEmpty() && !link.label.contains(link.displayHost, ignoreCase = true)) {
                Text(link.displayHost, style = Type.meta, color = mutedColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

private fun openUrlSafe(uriHandler: UriHandler, url: String) {
    if (!isSafeUrl(url)) return
    runCatching { uriHandler.openUri(url) }
}

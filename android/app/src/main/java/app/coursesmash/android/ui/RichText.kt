package app.coursesmash.android.ui

import android.annotation.SuppressLint
import android.graphics.Color as AndroidColor
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

private val MATH = Regex("""\\\((.+?)\\\)|\\\[([\s\S]+?)\\]""")

/**
 * Text the models wrote. Paired markdown markers are dropped and LaTeX inside \( \) or \[ \] is typeset,
 * the same rules as `plainText` and `rich` in the web app.
 *
 * Text without a formula, which is nearly all of it, is ordinary Compose text. Text with one is laid out by
 * the web app's own renderer, KaTeX, in a small web view, so formulas look the same on every platform.
 */
@Composable
fun RichText(source: String, style: TypeStyle, modifier: Modifier = Modifier, color: Color = LocalInk.current, heading: Boolean = false) {
    if (MATH.containsMatchIn(source)) MathText(source, style, color, modifier, heading) else T(plain(source), style, modifier, color, heading = heading)
}

/** True for text that is one formula and nothing else, such as the option "\(\Theta(n^2)\)". */
fun isFormula(source: String): Boolean = MATH.matchEntire(source.trim())?.let { MATH.findAll(source).count() == 1 } == true

/**
 * The text with every formula in plain Unicode, such as "Θ(n²)": what TalkBack reads,
 * and what holds the text's place until KaTeX has laid it out.
 */
fun spoken(source: String): String {
    val out = StringBuilder()
    var last = 0
    for (match in MATH.findAll(source)) {
        out.append(plain(source.substring(last, match.range.first)))
        out.append(unicodeMath(match.groupValues[1].ifEmpty { match.groupValues[2] }))
        last = match.range.last + 1
    }
    return out.append(plain(source.substring(last))).toString()
}

/** Heights KaTeX has reported, by page, so text seen before takes its final size at once. Only touched on the main thread. */
private val knownHeights = object : LinkedHashMap<String, Float>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Float>?) = size > 300
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun MathText(source: String, style: TypeStyle, color: Color, modifier: Modifier, heading: Boolean) {
    // A CSS pixel is a dp here. Sizes are worked out from sp as Compose does, so they follow the system font scale.
    val density = LocalDensity.current
    val size = with(density) { style.size.sp.toDp().value }
    val leading = with(density) { (style.size * style.leading).sp.toDp().value }
    val words = remember(source) { spoken(source) }
    val page = remember(source, style, size, leading) { mathPage(source, style, size, leading) }
    val colour = "#%06X".format(color.toArgb() and 0xFFFFFF)

    // The height follows the content once the fonts are in. Until then the text's place is held by its plain form,
    // which is close to the same height, so the screen barely moves when the formulas arrive. It is unseen at first,
    // so nothing flickers. On a slow phone, or if the web view never answers, it shows, so the text is never missing.
    var height by remember(page) { mutableStateOf(knownHeights[page]) }
    var ready by remember(page) { mutableStateOf(false) }
    var late by remember(page) { mutableStateOf(false) }
    LaunchedEffect(page) { delay(350); late = true }
    // Android's web view can be missing (while it updates), or its process can be killed when memory runs low. Either
    // way the text is shown in its plain form, and the app carries on.
    var failed by remember { mutableStateOf(false) }
    if (failed) {
        T(words, style, modifier, color, heading = heading)
        return
    }
    val known = height

    Box(modifier.fillMaxWidth().semantics { contentDescription = words; if (heading) heading() }) {
        if (!ready) T(words, style, Modifier.alpha(if (late) 1f else 0f).clearAndSetSemantics {}, color = color)
        AndroidView(
            modifier = (if (known == null) Modifier.matchParentSize() else Modifier.fillMaxWidth().height(known.dp))
                .alpha(if (ready) 1f else 0f)
                .then(if (ready) Modifier else Modifier.testTag("math-pending")),
            factory = { context ->
                val view = try { StillWebView(context) } catch (e: RuntimeException) { null }
                if (view == null) failed = true
                view?.apply {
                    webViewClient = object : WebViewClient() {
                        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                            failed = true
                            return true
                        }
                    }
                    // The only scripts that run here are the bundled KaTeX and math.js. Model text goes in through textContent.
                    settings.javaScriptEnabled = true
                    settings.allowContentAccess = false
                    settings.blockNetworkLoads = true
                    settings.textZoom = 100
                    // A very wide matrix is shrunk as far as it takes to fit, so no smallest size may stop it.
                    settings.minimumFontSize = 1
                    settings.minimumLogicalFontSize = 1
                    setBackgroundColor(AndroidColor.TRANSPARENT)
                    // No software layer: Android 16's web view draws one squeezed sideways once the view's height has changed.
                    isVerticalScrollBarEnabled = false
                    isHorizontalScrollBarEnabled = false
                    overScrollMode = View.OVER_SCROLL_NEVER
                    isClickable = false
                    isLongClickable = false
                    isFocusable = false
                    // TalkBack reads the plain form above, not KaTeX's boxes.
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                    val bridge = MathBridge(this)
                    tag = bridge
                    addJavascriptInterface(bridge, "Android")
                } ?: View(context)
            },
            update = { shown ->
                val view = shown as? WebView ?: return@AndroidView
                val bridge = view.tag as MathBridge
                bridge.onSize = { reported ->
                    knownHeights[page] = reported
                    height = reported
                    ready = true
                }
                if (bridge.colour != colour) {
                    // A new colour, as when an option is chosen, is set in place. Loading the page again would blink.
                    bridge.colour = colour
                    if (bridge.page == page) view.evaluateJavascript("window.setColour && setColour('$colour')", null)
                }
                if (bridge.page != page) {
                    bridge.page = page
                    bridge.load += 1
                    val html = page.replace(PAGE_NUMBER, bridge.load.toString())
                    view.loadDataWithBaseURL("file:///android_asset/", html, "text/html", "utf-8", null)
                }
            },
            onRelease = { view -> (view as? WebView)?.destroy() },
        )
    }
}

/** What math.js can reach: the text colour, and one call to say how tall the laid-out text is. */
private class MathBridge(private val view: WebView) {
    var page: String? = null
    var load = 0
    @Volatile var colour = ""
    var onSize: (Float) -> Unit = {}

    @JavascriptInterface
    fun colour(): String = colour

    /** Called on the web view's own thread. A report from a page that has since been replaced is dropped. */
    @JavascriptInterface
    fun size(load: Int, height: Double) {
        view.post { if (load == this.load && height > 0) onSize(height.toFloat()) }
    }
}

private const val PAGE_NUMBER = "/*page*/0"

private fun mathPage(source: String, style: TypeStyle, size: Float, leading: Float): String {
    val weight = style.weight.weight
    val file = when {
        weight >= 800 -> "inter_tight_extrabold"
        weight >= 600 -> "inter_tight_semibold"
        weight >= 500 -> "inter_tight_medium"
        else -> "inter_tight_regular"
    }
    // JSON, with < escaped so nothing in the text can close the script element.
    val text = Json.encodeToString(String.serializer(), source).replace("<", "\\u003c")
    val fallback = Json.encodeToString(
        ListSerializer(String.serializer()),
        MATH.findAll(source).map { unicodeMath(it.groupValues[1].ifEmpty { it.groupValues[2] }) }.toList(),
    ).replace("<", "\\u003c")
    return """
        <!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
        <link rel="stylesheet" href="katex.min.css"><link rel="stylesheet" href="math.css">
        <style>
          @font-face { font-family: "Inter Tight"; src: url("file:///android_res/font/$file.ttf"); }
          body { font: $weight ${size}px/${leading}px "Inter Tight", sans-serif; letter-spacing: ${style.tracking}em; }
        </style></head><body${if (weight >= 600) " class=\"heading\"" else ""}><div id="text"></div>
        <script src="katex.min.js"></script>
        <script>const SOURCE = $text; const FALLBACK = $fallback; const PAGE = $PAGE_NUMBER;</script>
        <script src="math.js"></script></body></html>
    """.trimIndent()
}

/**
 * A web view that only shows something. It takes no touches, so a tap reaches the option it sits in
 * and a drag that starts on it still scrolls the page.
 */
@SuppressLint("ViewConstructor")
class StillWebView(context: android.content.Context) : WebView(context) {
    override fun dispatchTouchEvent(event: android.view.MotionEvent): Boolean = false
}

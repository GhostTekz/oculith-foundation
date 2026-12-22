package com.ghosttekz.ocudraw.community

import android.app.AlertDialog
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private var stylusButtonDown = false

  // Back is the page's (below), not the WebView history's.
  override val handleBackNavigation: Boolean = false

  /**
   * Debug builds: StrictMode reports a URI handed to another app without an
   * explicit grant (Android 18 drops the implicit grant for share and camera
   * intents). detectImplicitUriPermissionGrant exists from API 37, so it is
   * called by name; the log says when this Android has none. The field
   * acceptance suite reads these lines.
   */
  private fun strictModeForUriGrants() {
    if (!BuildConfig.DEBUG) return
    try {
      val builder = android.os.StrictMode.VmPolicy.Builder(android.os.StrictMode.getVmPolicy())
      val detect = builder.javaClass.getMethod("detectImplicitUriPermissionGrant")
      detect.invoke(builder)
      android.os.StrictMode.setVmPolicy(builder.penaltyLog().build())
      android.util.Log.i("OcuStrictMode", "detectImplicitUriPermissionGrant on")
    } catch (e: NoSuchMethodException) {
      android.util.Log.i("OcuStrictMode", "detectImplicitUriPermissionGrant not available on API ${android.os.Build.VERSION.SDK_INT}")
    } catch (e: Exception) {
      android.util.Log.w("OcuStrictMode", "StrictMode: ${e.message}")
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    strictModeForUriGrants()
    // The release-test build (R8, debug-signed): the WebView's debugging port
    // for the acceptance suites. Off in every release-key build.
    if (BuildConfig.WEBVIEW_DEBUG) android.webkit.WebView.setWebContentsDebuggingEnabled(true)
    // Light bar icons over the dark window colour.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    // Edge to edge is enforced from API 35: the status and navigation bars
    // (and a display cutout) draw over the window. Keep the WebView clear of
    // them, and of the on-screen keyboard, by padding the content view; the
    // bars show the window background behind them.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    warnIfWebViewTooOld()
    // The back button and the back gesture (predictive back, through the
    // dispatcher): the page steps back one level (a dialog, a menu, a
    // drawer or pane, a shape being placed, one jump between sheets) and
    // answers 'exit' when nothing of that is left; then the app goes to the
    // background with its task, as the root of a task does since Android 12.
    // On a tablet no drawing is closed by Back: they stay open as they are
    // (js/input/android-back.js has the order). The phone viewer still
    // closes its drawing before it answers 'exit'.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val view = webView
        if (view == null) {
          moveTaskToBack(true)
          return
        }
        view.evaluateJavascript("(window.__ocuBack ? window.__ocuBack() : 'exit')") { result ->
          if (result == null || result.contains("exit")) moveTaskToBack(true)
        }
      }
    })
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    // The WebView's text zoom stays 100: it would scale every text on the
    // page, the drawing's text layer and markup editors too. The page reads
    // the system font size here instead and scales its interface text by it
    // (js/ui/text-scale.js; Preferences ▸ Behavior ▸ Text size).
    webView.settings.textZoom = 100
    webView.addJavascriptInterface(SystemText(), "OcuSystemText")
    // The page's client is set right after this hook (wry): wrap it once it is.
    Handler(Looper.getMainLooper()).post {
      val inner = webView.webViewClient
      if (inner !is RecoveringClient) webView.webViewClient = RecoveringClient(inner)
    }
  }

  // The system font scale (Settings ▸ Display ▸ Font size: 1.0, 1.15, 1.3,
  // 1.5 and up), read live. The activity handles a font scale change itself
  // (configChanges in the manifest): tell the page, which applies it when
  // its text size follows the system.
  private inner class SystemText {
    @android.webkit.JavascriptInterface
    fun fontScale(): Float = resources.configuration.fontScale
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    sendToPage("window.dispatchEvent(new Event('ocudraw:font-scale'))")
  }

  // ── An Android System WebView too old for the page ──────────────────────
  // The page needs Chrome MIN_WEBVIEW_MAJOR or later. Below it the page does
  // not start, or starts and cannot open a drawing, so there is no way on
  // from here: the notice says what to update, offers the Play Store, and
  // stays until the app is closed. A test build can pretend an old version
  // (the intent extra ocudraw.webviewVersion).
  private fun warnIfWebViewTooOld() {
    val pretend = if (BuildConfig.DEBUG) intent?.getStringExtra("ocudraw.webviewVersion") else null
    val pkg = WebView.getCurrentWebViewPackage()
    val version = pretend ?: pkg?.versionName ?: return
    val major = version.substringBefore('.').toIntOrNull() ?: return
    if (major >= MIN_WEBVIEW_MAJOR) return
    val store = pkg?.packageName ?: "com.google.android.webview"
    val notice = AlertDialog.Builder(this)
      .setTitle("Update Android System WebView")
      .setMessage("This tablet's Android System WebView is version $version. ${getString(R.string.app_name)} needs version $MIN_WEBVIEW_MAJOR or later to show drawings correctly. Update Android System WebView in the Play Store or through the tablet's system updates, then open the app again.")
      .setPositiveButton("Open Play Store", null)
      .setNegativeButton("Close") { _, _ -> finishAffinity() }
      // Back closes the app like Close; a touch beside the notice does nothing.
      .setOnCancelListener { finishAffinity() }
      .show()
    notice.setCanceledOnTouchOutside(false)
    // Set on the shown button, not in the builder: a builder button closes
    // the notice, and it has to be there still when the store does not open
    // or the person comes back without the update.
    notice.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { openInStore(store) }
  }

  // The store's page of the WebView: the store app, else its web page. A
  // tablet with neither keeps the notice, whose words say what to update.
  private fun openInStore(pkg: String) {
    for (address in listOf("market://details?id=$pkg", "https://play.google.com/store/apps/details?id=$pkg")) {
      try {
        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(address)))
        return
      } catch (_: Exception) { /* nothing on this tablet opens that address */ }
    }
    Logger.error("no app opens the store page of $pkg")
  }

  // ── The page's web process died ─────────────────────────────────────────
  // Without a handler the whole app is ended with it. Start again instead:
  // the new run offers the unsaved markups the crash-recovery file kept.
  private inner class RecoveringClient(private val inner: WebViewClient) : WebViewClient() {
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
      inner.shouldInterceptRequest(view, request)

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
      inner.shouldOverrideUrlLoading(view, request)

    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) =
      inner.onPageStarted(view, url, favicon)

    override fun onPageFinished(view: WebView, url: String) = inner.onPageFinished(view, url)

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) =
      inner.onReceivedError(view, request, error)

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      Logger.error("the page's web process ended (crashed: ${detail.didCrash()}); starting again")
      restartAfterRendererGone(view)
      return true
    }
  }

  private fun restartAfterRendererGone(view: WebView) {
    // The next start opens the session's drawings again (DocumentPlugin.takeRendererGone).
    getSharedPreferences(SHELL_PREFS, MODE_PRIVATE).edit().putLong(RENDERER_GONE_AT, System.currentTimeMillis()).commit()
    try {
      (view.parent as? android.view.ViewGroup)?.removeView(view)
      view.destroy()
    } catch (_: Exception) { /* the view is gone with its process */ }
    webView = null
    // Words instead of a blank page while this process ends.
    val words = android.widget.TextView(this).apply {
      gravity = android.view.Gravity.CENTER
      textSize = 18f
      setPadding(48, 48, 48, 48)
    }
    say(words, R.string.restart_starting_again)
    try { setContentView(words) } catch (_: Exception) { /* no window any more */ }
    // First the document work already queued runs to its end (a save, its
    // swap and journal: NativeWork), so the end of this process never cuts
    // it off; the words say so when it takes a moment.
    Thread {
      var done = NativeWork.drain(SAVE_WORDS_AFTER_MS)
      if (!done) {
        runOnUiThread { say(words, R.string.restart_finishing_save) }
        done = NativeWork.drain(SAVE_WAIT_MS)
      }
      Logger.info("restart: the document work under way ${if (done) "ended" else "was still running after ${SAVE_WAIT_MS / 1000} s"}")
      runOnUiThread { endForRestart() }
    }.start()
  }

  // The restart's words on the screen, also in the system log (tag
  // OcuDocument), since they may show for less than a second.
  private fun say(words: android.widget.TextView, text: Int) {
    words.setText(text)
    android.util.Log.i("OcuDocument", "restart: the screen says: ${getString(text)}")
  }

  // In front: a helper process opens the app again (RestartActivity). This
  // process finishes its activity and ends once that activity is destroyed,
  // which the system does only after the helper is in front: no process
  // dies while its activity is being paused or has just started another
  // (Android 11 then sometimes dropped the start and left the home screen).
  // In the background (the person left the app): nothing is started; the
  // next start offers the markups. Should the destroy never come, this
  // process ends after a grace period.
  private fun endForRestart() {
    if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
      startActivity(Intent(this, RestartActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        .putExtra(RestartActivity.EXTRA_PID, Process.myPid()))
    }
    lifecycle.addObserver(androidx.lifecycle.LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_DESTROY) Process.killProcess(Process.myPid())
    })
    finishAffinity()
    Handler(Looper.getMainLooper()).postDelayed({ Process.killProcess(Process.myPid()) }, RestartActivity.OLD_PROCESS_GRACE_MS)
  }

  // A system dialog (the crash-recovery question, a picker) took the focus:
  // give it back to the page when the window has it again, or a keyboard's
  // shortcuts (Ctrl+S) reach nothing until the page is tapped.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    val view = webView ?: return
    if (!hasFocus) return
    if (!view.hasFocus()) view.requestFocus()
    sendToPage("if (!document.hasFocus()) window.focus()")
  }

  // ── Leaving the app: the page writes its crash recovery now ─────────────
  override fun onStop() {
    sendToPage("window.dispatchEvent(new Event('ocudraw:app-stop'))")
    super.onStop()
  }

  // ── Pen side buttons (pen-button.js) ────────────────────────────────────
  // The S Pen's side button (BUTTON_STYLUS_PRIMARY on its motion events), the
  // OnePlus Stylo's (KEYCODE_F21) and Android 14's stylus button keys do not
  // reach the page as a pointer button. Tell the page; a key is consumed, so
  // nothing is typed. The event's own times (uptime ms) go along, so the page
  // tells a click from a hold by when the button moved, not by when the
  // message reached it: a busy main thread can deliver key-up late.
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.keyCode in PEN_BUTTON_KEYS) {
      if (event.repeatCount == 0 && (event.action == KeyEvent.ACTION_DOWN || event.action == KeyEvent.ACTION_UP)) {
        penButton(event.action == KeyEvent.ACTION_DOWN, "key-${event.keyCode}", event.eventTime, event.downTime)
      }
      return true
    }
    return super.dispatchKeyEvent(event)
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    stylusButton(event)
    return super.dispatchTouchEvent(event)
  }

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    stylusButton(event)
    return super.dispatchGenericMotionEvent(event)
  }

  private fun stylusButton(event: MotionEvent) {
    if (event.getToolType(0) != MotionEvent.TOOL_TYPE_STYLUS) return
    val down = (event.buttonState and MotionEvent.BUTTON_STYLUS_PRIMARY) != 0
    if (down != stylusButtonDown) {
      stylusButtonDown = down
      penButton(down, "stylus-primary", event.eventTime, null)
    }
  }

  // at: when the button moved; downTime: when a key went down (a key's own,
  // not a motion gesture's). Both on the uptime clock.
  private fun penButton(down: Boolean, source: String, at: Long, downTime: Long?) {
    val downPart = if (downTime != null) ",downTime:$downTime" else ""
    sendToPage("window.dispatchEvent(new CustomEvent('ocudraw:pen-button',{detail:{down:$down,source:'$source',at:$at$downPart}}))")
  }

  private fun sendToPage(script: String) {
    try { webView?.evaluateJavascript(script, null) } catch (_: Exception) { /* no page */ }
  }

  companion object {
    // The shell's own small settings, and when the page's process last died.
    const val SHELL_PREFS = "ocudraw-shell"
    const val RENDERER_GONE_AT = "rendererGoneAt"
    /** After the page's web process died: the save words show when the document work takes longer than this. */
    const val SAVE_WORDS_AFTER_MS = 300L
    /** At most this long for the document work under way before the process ends anyway (its journal then covers it). */
    const val SAVE_WAIT_MS = 120_000L

    // The oldest Android System WebView on which a drawing is opened, marked
    // up and saved in the acceptance runs. The page is built for Chrome 107
    // and defines the newer functions it calls itself
    // (js/core/standard-additions.js); scripts/webview-floor.mjs lists what
    // the bundle may use above this number, and a build fails on anything else.
    const val MIN_WEBVIEW_MAJOR = 109

    // KEYCODE_F21 (the OnePlus Stylo) and KEYCODE_STYLUS_BUTTON_PRIMARY,
    // _SECONDARY, _TERTIARY and _TAIL (Android 14).
    private val PEN_BUTTON_KEYS = setOf(
      KeyEvent.KEYCODE_F21,
      KeyEvent.KEYCODE_STYLUS_BUTTON_PRIMARY,
      KeyEvent.KEYCODE_STYLUS_BUTTON_SECONDARY,
      KeyEvent.KEYCODE_STYLUS_BUTTON_TERTIARY,
      KeyEvent.KEYCODE_STYLUS_BUTTON_TAIL,
    )
  }
}

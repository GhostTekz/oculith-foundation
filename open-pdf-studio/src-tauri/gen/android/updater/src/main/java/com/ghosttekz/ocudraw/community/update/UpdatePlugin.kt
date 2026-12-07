package com.ghosttekz.ocudraw.community.update

// Installs a downloaded update for src-tauri/src/mobile_update.rs, which has
// already checked the APK against the signed manifest (size and SHA-256).
//
// - The first time, Android asks the user to allow "install unknown apps"
//   for this app; install answers { state: "permission" } after opening
//   that setting, and the page asks again when the app comes back.
// - The APK is written into a PackageInstaller session on a worker thread
//   (tens of MB; never on the main thread). From API 31, once this app is
//   the installer of record, the session needs no confirmation
//   (USER_ACTION_NOT_REQUIRED); otherwise the system's confirmation shows.
// - What Android answers for the session is kept by UpdateStatusReceiver
//   (InstallLedger); installStatus gives it to the page. A confirmation is
//   shown from this activity while it is in front, or when it comes back
//   to the front, and again when the page asks (openConfirmation).
// - Each step is written to the system log (tag OcuUpdate), in a release
//   build too: what an update did on a tablet can be read there afterwards.
//   A line holds the step and the update's own facts only: the session's
//   number, the size, Android's status and sentence, the kind of an error.
//   Never a document, a path or anything about the person or the tablet.
// - Android refuses an APK signed with another key, or an older version
//   code; a failed install leaves the running version as it is.

import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.concurrent.Executors

@InvokeArg
class UpdateInstallArgs {
  lateinit var path: String
  // Ask for Android's confirmation even where it would install without one
  // (the acceptance suites; it can only make an install stricter).
  var confirm: Boolean = false
}

@TauriPlugin
class UpdatePlugin(private val activity: Activity) : Plugin(activity) {
  // One install at a time, off the main thread.
  private val worker = Executors.newSingleThreadExecutor()

  @Command
  fun canInstall(invoke: Invoke) {
    invoke.resolve(JSObject().put("allowed", activity.packageManager.canRequestPackageInstalls()))
  }

  // Whether this activity is in front (not Android's confirmation, not a
  // setting): known from the first pause or resume on, before that from
  // the window's focus.
  @Volatile
  private var inFront: Boolean? = null

  init {
    UpdateInstall.onConfirmation = { activity.runOnUiThread { showConfirmation(false) } }
  }

  override fun onResume() {
    inFront = true
    // A confirmation that arrived while the app was not in front.
    showConfirmation(false)
  }

  override fun onPause() {
    inFront = false
  }

  private fun front(): Boolean = inFront ?: activity.hasWindowFocus()

  /**
   * Show Android's confirmation of the waiting session from this activity:
   * once by itself while the activity is in front, and whenever the person
   * asks (`again`). On the main thread.
   */
  private fun showConfirmation(again: Boolean): Boolean {
    if (!again && !front()) return false
    if (activity.isFinishing || activity.isDestroyed) return false
    val confirm = UpdateInstall.ledger.confirmationToShow(again) ?: return false
    return try {
      activity.startActivity(confirm)
      UpdateInstall.ledger.shown(null)
      Log.i(UpdateInstall.TAG, "update: confirmation shown")
      true
    } catch (e: Exception) {
      UpdateInstall.ledger.shown(e.message ?: e.toString())
      Log.e(UpdateInstall.TAG, "update: confirmation not shown: ${e.javaClass.simpleName}")
      false
    }
  }

  /**
   * What became of the session handed to Android in this run of the app
   * (InstallLedger), whether this activity is in front, and whether the app
   * may install updates.
   */
  @Command
  fun installStatus(invoke: Invoke) {
    val s = UpdateInstall.ledger.snapshot()
    invoke.resolve(
      JSObject()
        .put("state", s.state)
        .put("session", s.session)
        .put("status", s.status)
        .put("code", s.code)
        .put("message", s.message)
        .put("opened", s.opened)
        .put("openError", s.openError)
        .put("canOpen", s.canOpen)
        .put("front", front())
        .put("allowed", activity.packageManager.canRequestPackageInstalls())
    )
  }

  /** Show the waiting confirmation again (the person asked for it on the page). */
  @Command
  fun openConfirmation(invoke: Invoke) {
    activity.runOnUiThread {
      val opened = showConfirmation(true)
      val error: String? = if (opened) null else UpdateInstall.ledger.snapshot().openError ?: "no confirmation is waiting"
      invoke.resolve(JSObject().put("opened", opened).put("error", error))
    }
  }

  @Command
  fun install(invoke: Invoke) {
    val args = invoke.parseArgs(UpdateInstallArgs::class.java)
    val file = File(args.path)
    // Only an APK the app downloaded into its own cache.
    val cache = activity.cacheDir.canonicalFile
    if (!file.canonicalPath.startsWith(cache.path + File.separator) || !file.isFile) {
      invoke.reject("not a downloaded update")
      return
    }
    if (!activity.packageManager.canRequestPackageInstalls()) {
      val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
      activity.startActivity(intent)
      Log.i(UpdateInstall.TAG, "update: installs are not allowed for this app yet; Android's setting opened")
      invoke.resolve(JSObject().put("state", "permission"))
      return
    }
    worker.execute {
      var id = InstallLedger.NO_SESSION
      try {
        val installer = activity.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
          setAppPackageName(activity.packageName)
          setSize(file.length())
          setInstallReason(PackageManager.INSTALL_REASON_USER)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            setRequireUserAction(
              if (args.confirm) PackageInstaller.SessionParams.USER_ACTION_REQUIRED
              else PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED
            )
          }
        }
        id = installer.createSession(params)
        installer.openSession(id).use { session ->
          session.openWrite("base.apk", 0, file.length()).use { out ->
            file.inputStream().use { it.copyTo(out, 1 shl 20) }
            session.fsync(out)
          }
          val status = Intent(activity, UpdateStatusReceiver::class.java)
            .setAction(UpdateStatusReceiver.ACTION)
            .setPackage(activity.packageName)
          val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
          val pending = PendingIntent.getBroadcast(activity, id, status, flags)
          // Before the commit: Android's answer may come at once.
          UpdateInstall.ledger.handedOver(id)
          session.commit(pending.intentSender)
        }
        Log.i(UpdateInstall.TAG, "update: session $id committed (${file.length()} bytes)")
        invoke.resolve(JSObject().put("state", "committed").put("session", id))
      } catch (e: Exception) {
        UpdateInstall.ledger.abandoned(id)
        Log.e(UpdateInstall.TAG, "update: install failed: ${e.javaClass.simpleName}")
        invoke.reject(e.message ?: "install failed")
      }
    }
  }
}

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
//   (USER_ACTION_NOT_REQUIRED); otherwise the system's confirmation shows
//   (UpdateStatusReceiver starts it).
// - Android refuses an APK signed with another key, or an older version
//   code; a failed install leaves the running version as it is.

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import app.tauri.Logger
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
}

@TauriPlugin
class UpdatePlugin(private val activity: Activity) : Plugin(activity) {
  // One install at a time, off the main thread.
  private val worker = Executors.newSingleThreadExecutor()

  @Command
  fun canInstall(invoke: Invoke) {
    invoke.resolve(JSObject().put("allowed", activity.packageManager.canRequestPackageInstalls()))
  }

  /** The result of the last session that failed (kept by UpdateStatusReceiver), then cleared. */
  @Command
  fun lastResult(invoke: Invoke) {
    val prefs = activity.getSharedPreferences(UpdateStatusReceiver.PREFS, Context.MODE_PRIVATE)
    val out = JSObject()
      .put("status", prefs.getInt(UpdateStatusReceiver.KEY_STATUS, Int.MIN_VALUE))
      .put("message", prefs.getString(UpdateStatusReceiver.KEY_MESSAGE, null))
    prefs.edit().clear().apply()
    invoke.resolve(out)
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
      invoke.resolve(JSObject().put("state", "permission"))
      return
    }
    worker.execute {
      try {
        val installer = activity.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
          setAppPackageName(activity.packageName)
          setSize(file.length())
          setInstallReason(PackageManager.INSTALL_REASON_USER)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
          }
        }
        val id = installer.createSession(params)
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
          session.commit(pending.intentSender)
        }
        Logger.info("update: session $id committed (${file.length()} bytes)")
        invoke.resolve(JSObject().put("state", "committed").put("session", id))
      } catch (e: Exception) {
        Logger.error("update: install failed: ${e.message}")
        invoke.reject(e.message ?: "install failed")
      }
    }
  }
}

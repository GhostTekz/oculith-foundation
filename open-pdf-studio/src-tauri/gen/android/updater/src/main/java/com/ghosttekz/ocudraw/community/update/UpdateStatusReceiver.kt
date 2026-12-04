package com.ghosttekz.ocudraw.community.update

// The PackageInstaller session's result. Pending user action: show the
// system's confirmation (the first update, or before API 31). Failure: keep
// the status for the page (UpdatePlugin.lastResult); the running version
// stays. Success: Android replaces the app (PackageReplacedReceiver).

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import app.tauri.Logger

class UpdateStatusReceiver : BroadcastReceiver() {
  companion object {
    const val ACTION = "com.ghosttekz.ocudraw.community.update.STATUS"
    const val PREFS = "oculith-update"
    const val KEY_STATUS = "status"
    const val KEY_MESSAGE = "message"
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION) return
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
    when (status) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        val confirm: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        } else {
          @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
        }
        if (confirm != null) {
          confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          try { context.startActivity(confirm) } catch (e: Exception) { Logger.error("update: confirm: ${e.message}") }
        }
      }
      PackageInstaller.STATUS_SUCCESS -> Logger.info("update: installed")
      else -> {
        Logger.error("update: status $status: $message")
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
          .putInt(KEY_STATUS, status).putString(KEY_MESSAGE, message).apply()
      }
    }
  }
}

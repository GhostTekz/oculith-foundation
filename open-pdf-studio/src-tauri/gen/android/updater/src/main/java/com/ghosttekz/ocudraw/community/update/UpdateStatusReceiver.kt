package com.ghosttekz.ocudraw.community.update

// The PackageInstaller session's result, written down for the page
// (InstallLedger, read through UpdatePlugin.installStatus). Pending user
// action: Android's confirmation is kept, and the plugin shows it from the
// app's own screen when that is in front (a receiver may not be allowed to
// start it). Failure: the status and Android's sentence are kept; the
// running version stays. Success: Android replaces the app
// (PackageReplacedReceiver).

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log

/** One record for the process: the receiver writes it, the plugin reads it. */
object UpdateInstall {
  /** The system log tag of the updater's lines. */
  const val TAG = "OcuUpdate"

  val ledger = InstallLedger<Intent>()

  /** Set by the plugin: a confirmation waits to be shown. */
  @Volatile
  var onConfirmation: (() -> Unit)? = null
}

class UpdateStatusReceiver : BroadcastReceiver() {
  companion object {
    const val ACTION = "com.ghosttekz.ocudraw.community.update.STATUS"
  }

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != ACTION) return
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
    val session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, InstallLedger.NO_SESSION)
    val confirm: Intent? = if (status != PackageInstaller.STATUS_PENDING_USER_ACTION) {
      null
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
    } else {
      @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
    }
    val waits = UpdateInstall.ledger.answered(session, status, message, confirm)
    when (status) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        Log.i(UpdateInstall.TAG, "update: session $session waits for a confirmation")
        if (waits) UpdateInstall.onConfirmation?.invoke()
      }
      PackageInstaller.STATUS_SUCCESS -> Log.i(UpdateInstall.TAG, "update: installed")
      else -> Log.e(UpdateInstall.TAG, "update: status $status: $message")
    }
  }
}

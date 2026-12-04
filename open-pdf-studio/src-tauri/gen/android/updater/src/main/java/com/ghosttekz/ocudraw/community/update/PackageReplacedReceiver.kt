package com.ghosttekz.ocudraw.community.update

// After an update the system stops the old app. Open the new version again
// (the page then shows "What's new"). Android may not allow an activity
// start from the background; then the app opens on the next tap, as usual.

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import app.tauri.Logger

class PackageReplacedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      context.startActivity(launch)
    } catch (e: Exception) {
      Logger.info("update: replaced; not reopened (${e.message})")
    }
  }
}

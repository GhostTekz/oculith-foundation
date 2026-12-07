package com.ghosttekz.ocudraw.community.update

// After an update the system stops the old app. Open the new version again
// (the page then shows "What's new"). Android may not allow an activity
// start from the background; then the app opens on the next tap, as usual.

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

class PackageReplacedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      context.startActivity(launch)
      Log.i(UpdateInstall.TAG, "update: replaced; asked Android to open the app again")
    } catch (e: Exception) {
      Log.i(UpdateInstall.TAG, "update: replaced; not reopened (${e.javaClass.simpleName})")
    }
  }
}

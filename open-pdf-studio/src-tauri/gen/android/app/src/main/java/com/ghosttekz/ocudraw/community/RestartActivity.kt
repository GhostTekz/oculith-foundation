package com.ghosttekz.ocudraw.community

// Starts the app again after the page's web process died. It runs in its own
// process (AndroidManifest.xml): the app's process asks for it and ends; this
// one waits for that, opens the app in a new process (which offers the
// unsaved markups of the crash-recovery file), and ends too.

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Process

class RestartActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val oldPid = intent.getIntExtra(EXTRA_PID, -1)
    Thread {
      // The old process ends on its own (MainActivity); wait for it, briefly.
      val proc = java.io.File("/proc/$oldPid")
      var waited = 0
      while (oldPid > 0 && proc.exists() && waited < 3000) {
        Thread.sleep(50)
        waited += 50
      }
      runOnUiThread {
        val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        }
        if (launch != null) startActivity(launch)
        finish()
        Process.killProcess(Process.myPid())
      }
    }.start()
  }

  companion object {
    const val EXTRA_PID = "ocudraw.restart.pid"
  }
}

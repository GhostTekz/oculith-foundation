package com.ghosttekz.ocudraw.community

// Starts the app again after the page's web process died. It runs in its own
// process and its own task (AndroidManifest.xml). The order matters, because
// a process that dies while one of its activities is being paused or has
// just started another can lose that start (Android 11 then left the home
// screen and no app):
//  1. The old process lets its document work run to its end, starts this
//     activity, finishes its own and ends when that one is destroyed, which
//     is after this one is in front (MainActivity.restartAfterRendererGone).
//  2. This activity waits until the system lists no process of the app's
//     own (only then may the app start: a start while the old process lives
//     goes into it and ends with it); only if it is still there after a
//     while does it end it (the same app, so it may).
//  3. It starts the app in a new task, the old one cleared, and only
//     finishes. The system stops and destroys it once the app is up; this
//     process ends then, in onDestroy, never right after the start.
// The new process offers the unsaved markups of the crash-recovery file.

import android.app.Activity
import android.content.Intent
import android.os.Process

class RestartActivity : Activity() {
  private var begun = false

  override fun onResume() {
    super.onResume()
    if (begun) return
    begun = true
    val oldPid = intent.getIntExtra(EXTRA_PID, -1)
    Thread {
      // The app must not be started while its old process lives: the start
      // would go into that process and end with it.
      var waited = 0
      while (oldProcessAlive(oldPid) && waited < OLD_PROCESS_WAIT_MS) {
        Thread.sleep(50)
        waited += 50
      }
      // Still there (its activity never destroyed): ended here, as a last resort.
      if (oldPid > 0 && oldPid != Process.myPid() && oldProcessAlive(oldPid)) {
        Process.killProcess(oldPid)
        var more = 0
        while (oldProcessAlive(oldPid) && more < 3000) { Thread.sleep(50); more += 50 }
      }
      runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        }
        if (launch != null) startActivity(launch)
        finish()
      }
    }.start()
  }

  /**
   * Whether the old process (or any process of the app's own, not this
   * helper's) still runs. Asked of the system: another process's /proc
   * entry is not visible to an app, so a file check reads "gone" too early.
   */
  private fun oldProcessAlive(oldPid: Int): Boolean {
    val am = getSystemService(ACTIVITY_SERVICE) as? android.app.ActivityManager ?: return false
    val running = try { am.runningAppProcesses } catch (_: Exception) { null } ?: return false
    return running.any { it.pid != Process.myPid() && (it.pid == oldPid || it.processName == packageName) }
  }

  override fun onDestroy() {
    super.onDestroy()
    // Destroyed after the app's own activity came up (or this one was
    // closed): nothing of this process is needed any more.
    if (isFinishing) Process.killProcess(Process.myPid())
  }

  companion object {
    const val EXTRA_PID = "ocudraw.restart.pid"
    /** How long this activity waits for the old process to end by itself. */
    const val OLD_PROCESS_WAIT_MS = 10_000
    /** The old process ends by itself this long after it started this activity, should its activity not be destroyed. */
    const val OLD_PROCESS_GRACE_MS = 8000L
  }
}

package com.ghosttekz.ocudraw.community.update

// What became of the install session the app handed to Android, kept for the
// page (UpdatePlugin.installStatus). Plain Kotlin, no Android classes: the
// confirmation is whatever the caller keeps (the system's Intent in the app,
// a string in the tests).
//
// A session is handed over ("committed"); Android then answers through
// UpdateStatusReceiver, once or more:
//   - it waits for the person ("confirm"): the confirmation is kept until
//     it could be shown from the app's own screen, and can be shown again;
//   - it failed ("failed"), with Android's status and sentence;
//   - it is installed ("success"); the running app seldom lives to see it.
// An answer for a session other than the one handed over last is ignored.

class InstallLedger<C : Any> {
  /** The record as the page gets it. */
  class Snapshot(
    val state: String,
    val session: Int,
    val status: Int,
    val code: String,
    val message: String?,
    val opened: Boolean,
    val openError: String?,
    val canOpen: Boolean,
  )

  companion object {
    const val NO_SESSION = -1
    const val NO_STATUS = Int.MIN_VALUE

    // android.content.pm.PackageInstaller.STATUS_* (InstallLedgerTest
    // compares them with the platform's).
    const val PENDING_USER_ACTION = -1
    const val SUCCESS = 0
    const val FAILURE = 1
    const val FAILURE_BLOCKED = 2
    const val FAILURE_ABORTED = 3
    const val FAILURE_INVALID = 4
    const val FAILURE_CONFLICT = 5
    const val FAILURE_STORAGE = 6
    const val FAILURE_INCOMPATIBLE = 7
    const val FAILURE_TIMEOUT = 8

    const val NONE = "none"
    const val COMMITTED = "committed"
    const val CONFIRM = "confirm"
    const val FAILED = "failed"
    const val DONE = "success"

    /** A failed status in a word, for the page's wording (js/mobile/self-update-failures.js). */
    fun codeOf(status: Int): String = when (status) {
      FAILURE_BLOCKED -> "blocked"
      FAILURE_ABORTED -> "aborted"
      FAILURE_INVALID -> "invalid"
      FAILURE_CONFLICT -> "conflict"
      FAILURE_STORAGE -> "storage"
      FAILURE_INCOMPATIBLE -> "incompatible"
      FAILURE_TIMEOUT -> "timeout"
      else -> "failure"
    }
  }

  private var session = NO_SESSION
  private var state = NONE
  private var status = NO_STATUS
  private var message: String? = null
  private var confirmation: C? = null
  private var opened = false
  private var openError: String? = null

  private fun begin(id: Int, next: String) {
    session = id
    state = next
    status = NO_STATUS
    message = null
    confirmation = null
    opened = false
    openError = null
  }

  /** A session is about to be committed: from here on Android's answer is waited for. */
  @Synchronized
  fun handedOver(id: Int) = begin(id, COMMITTED)

  /** The session could not be committed after all. */
  @Synchronized
  fun abandoned(id: Int) {
    if (session == id) begin(NO_SESSION, NONE)
  }

  /**
   * Android's answer for a session. True when a confirmation now waits to
   * be shown (confirmationToShow gives it).
   */
  @Synchronized
  fun answered(id: Int, answer: Int, sentence: String?, confirm: C?): Boolean {
    // An earlier session's late answer says nothing about the one waited for.
    if (session != NO_SESSION && id != NO_SESSION && id != session) return false
    if (session == NO_SESSION) session = id
    status = answer
    message = sentence
    when (answer) {
      PENDING_USER_ACTION -> {
        state = CONFIRM
        confirmation = confirm
        opened = false
        openError = if (confirm == null) "Android sent no confirmation to show" else null
      }
      SUCCESS -> {
        state = DONE
        confirmation = null
      }
      else -> {
        state = FAILED
        confirmation = null
      }
    }
    return state == CONFIRM && confirm != null
  }

  /**
   * The confirmation to show: once by itself (null when none waits or it
   * was shown already), and whenever the person asks for it again.
   */
  @Synchronized
  fun confirmationToShow(again: Boolean = false): C? {
    if (state != CONFIRM) return null
    return if (again || !opened) confirmation else null
  }

  /** The confirmation was shown, or could not be (`error` says why). */
  @Synchronized
  fun shown(error: String?) {
    if (state != CONFIRM) return
    if (error == null) {
      opened = true
      openError = null
    } else {
      openError = error
    }
  }

  @Synchronized
  fun snapshot(): Snapshot = Snapshot(
    state, session, status,
    if (state == FAILED) codeOf(status) else "",
    message, opened, openError,
    state == CONFIRM && confirmation != null,
  )
}

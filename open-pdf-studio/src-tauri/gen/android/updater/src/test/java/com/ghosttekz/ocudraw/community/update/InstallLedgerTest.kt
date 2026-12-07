package com.ghosttekz.ocudraw.community.update

// What the page is told about an install session (InstallLedger): the
// answers Android gives for it, in the orders they can come.

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InstallLedgerTest {
  private val ledger = InstallLedger<String>()

  @Test
  fun theStatusValuesAreThePlatformsOwn() {
    assertEquals(PackageInstaller.STATUS_PENDING_USER_ACTION, InstallLedger.PENDING_USER_ACTION)
    assertEquals(PackageInstaller.STATUS_SUCCESS, InstallLedger.SUCCESS)
    assertEquals(PackageInstaller.STATUS_FAILURE, InstallLedger.FAILURE)
    assertEquals(PackageInstaller.STATUS_FAILURE_BLOCKED, InstallLedger.FAILURE_BLOCKED)
    assertEquals(PackageInstaller.STATUS_FAILURE_ABORTED, InstallLedger.FAILURE_ABORTED)
    assertEquals(PackageInstaller.STATUS_FAILURE_INVALID, InstallLedger.FAILURE_INVALID)
    assertEquals(PackageInstaller.STATUS_FAILURE_CONFLICT, InstallLedger.FAILURE_CONFLICT)
    assertEquals(PackageInstaller.STATUS_FAILURE_STORAGE, InstallLedger.FAILURE_STORAGE)
    assertEquals(PackageInstaller.STATUS_FAILURE_INCOMPATIBLE, InstallLedger.FAILURE_INCOMPATIBLE)
    assertEquals(PackageInstaller.STATUS_FAILURE_TIMEOUT, InstallLedger.FAILURE_TIMEOUT)
  }

  @Test
  fun nothingHandedOverIsNone() {
    val s = ledger.snapshot()
    assertEquals("none", s.state)
    assertEquals(InstallLedger.NO_SESSION, s.session)
    assertEquals("", s.code)
    assertFalse(s.canOpen)
    assertNull(ledger.confirmationToShow())
    assertNull(ledger.confirmationToShow(again = true))
  }

  @Test
  fun aSessionHandedOverWaitsForAndroidsAnswer() {
    ledger.handedOver(7)
    val s = ledger.snapshot()
    assertEquals("committed", s.state)
    assertEquals(7, s.session)
    assertEquals(InstallLedger.NO_STATUS, s.status)
    assertNull(s.message)
  }

  @Test
  fun aSessionThatCouldNotBeCommittedIsForgotten() {
    ledger.handedOver(7)
    ledger.abandoned(8)
    assertEquals("committed", ledger.snapshot().state)
    ledger.abandoned(7)
    assertEquals("none", ledger.snapshot().state)
    assertEquals(InstallLedger.NO_SESSION, ledger.snapshot().session)
  }

  @Test
  fun aConfirmationIsKeptShownOnceByItselfAndAgainWhenAskedFor() {
    ledger.handedOver(7)
    assertTrue(ledger.answered(7, InstallLedger.PENDING_USER_ACTION, null, "confirm-7"))
    var s = ledger.snapshot()
    assertEquals("confirm", s.state)
    assertTrue(s.canOpen)
    assertFalse(s.opened)
    assertNull(s.openError)
    assertEquals("", s.code)
    // By itself: once.
    assertEquals("confirm-7", ledger.confirmationToShow())
    ledger.shown(null)
    assertTrue(ledger.snapshot().opened)
    assertNull(ledger.confirmationToShow())
    // The person asks for it again.
    assertEquals("confirm-7", ledger.confirmationToShow(again = true))
    s = ledger.snapshot()
    assertEquals("confirm", s.state)
    assertTrue(s.canOpen)
  }

  @Test
  fun aConfirmationThatCouldNotBeShownSaysWhyAndCanBeTriedAgain() {
    ledger.handedOver(7)
    ledger.answered(7, InstallLedger.PENDING_USER_ACTION, null, "confirm-7")
    ledger.shown("not allowed to start it")
    var s = ledger.snapshot()
    assertFalse(s.opened)
    assertEquals("not allowed to start it", s.openError)
    // Not shown yet: it is still the one to show.
    assertEquals("confirm-7", ledger.confirmationToShow())
    ledger.shown(null)
    s = ledger.snapshot()
    assertTrue(s.opened)
    assertNull(s.openError)
  }

  @Test
  fun aPendingAnswerWithoutAConfirmationSaysThereIsNothingToShow() {
    ledger.handedOver(7)
    assertFalse(ledger.answered(7, InstallLedger.PENDING_USER_ACTION, null, null))
    val s = ledger.snapshot()
    assertEquals("confirm", s.state)
    assertFalse(s.canOpen)
    assertEquals("Android sent no confirmation to show", s.openError)
    assertNull(ledger.confirmationToShow(again = true))
  }

  @Test
  fun aFailureKeepsAndroidsStatusAndSentenceAndDropsTheConfirmation() {
    ledger.handedOver(7)
    ledger.answered(7, InstallLedger.PENDING_USER_ACTION, null, "confirm-7")
    ledger.shown(null)
    assertFalse(ledger.answered(7, InstallLedger.FAILURE_ABORTED, "INSTALL_FAILED_ABORTED: User rejected permissions", null))
    val s = ledger.snapshot()
    assertEquals("failed", s.state)
    assertEquals(InstallLedger.FAILURE_ABORTED, s.status)
    assertEquals("aborted", s.code)
    assertEquals("INSTALL_FAILED_ABORTED: User rejected permissions", s.message)
    assertFalse(s.canOpen)
    assertNull(ledger.confirmationToShow(again = true))
    // Showing a confirmation that is gone changes nothing.
    ledger.shown("late")
    assertNull(ledger.snapshot().openError)
  }

  @Test
  fun everyFailedStatusHasAWord() {
    val words = mapOf(
      InstallLedger.FAILURE to "failure",
      InstallLedger.FAILURE_BLOCKED to "blocked",
      InstallLedger.FAILURE_ABORTED to "aborted",
      InstallLedger.FAILURE_INVALID to "invalid",
      InstallLedger.FAILURE_CONFLICT to "conflict",
      InstallLedger.FAILURE_STORAGE to "storage",
      InstallLedger.FAILURE_INCOMPATIBLE to "incompatible",
      InstallLedger.FAILURE_TIMEOUT to "timeout",
      99 to "failure",
    )
    for ((status, word) in words) {
      assertEquals(word, InstallLedger.codeOf(status))
      val fresh = InstallLedger<String>()
      fresh.handedOver(1)
      fresh.answered(1, status, "why", null)
      assertEquals("failed", fresh.snapshot().state)
      assertEquals(word, fresh.snapshot().code)
    }
  }

  @Test
  fun successIsRecorded() {
    ledger.handedOver(7)
    assertFalse(ledger.answered(7, InstallLedger.SUCCESS, null, null))
    val s = ledger.snapshot()
    assertEquals("success", s.state)
    assertEquals("", s.code)
  }

  @Test
  fun anEarlierSessionsLateAnswerIsIgnored() {
    ledger.handedOver(7)
    ledger.handedOver(8)
    assertFalse(ledger.answered(7, InstallLedger.FAILURE_CONFLICT, "late", null))
    assertFalse(ledger.answered(7, InstallLedger.PENDING_USER_ACTION, null, "confirm-7"))
    val s = ledger.snapshot()
    assertEquals("committed", s.state)
    assertEquals(8, s.session)
    assertNull(ledger.confirmationToShow(again = true))
  }

  @Test
  fun anAnswerThatNamesNoSessionCountsForTheOneWaitedFor() {
    ledger.handedOver(7)
    ledger.answered(InstallLedger.NO_SESSION, InstallLedger.FAILURE_STORAGE, "no room", null)
    assertEquals("failed", ledger.snapshot().state)
    assertEquals("storage", ledger.snapshot().code)
    assertEquals(7, ledger.snapshot().session)
  }

  @Test
  fun anAnswerWithNothingHandedOverInThisRunIsStillRecorded() {
    // The app was started again while Android still worked on a session.
    assertTrue(ledger.answered(12, InstallLedger.PENDING_USER_ACTION, null, "confirm-12"))
    val s = ledger.snapshot()
    assertEquals("confirm", s.state)
    assertEquals(12, s.session)
    assertEquals("confirm-12", ledger.confirmationToShow())
  }

  @Test
  fun aNewSessionStartsClean() {
    ledger.handedOver(7)
    ledger.answered(7, InstallLedger.FAILURE_INVALID, "bad", null)
    ledger.handedOver(8)
    val s = ledger.snapshot()
    assertEquals("committed", s.state)
    assertEquals(8, s.session)
    assertEquals(InstallLedger.NO_STATUS, s.status)
    assertNull(s.message)
    assertEquals("", s.code)
    assertFalse(s.opened)
  }
}

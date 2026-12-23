package com.ghosttekz.ocudraw.community

// The decision on a journal of an interrupted save (ReplaceJournal) and the
// free space a save by range asks for (SpaceCheck), on real files.

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files

class ReplaceJournalTest {
  private val dir: File = Files.createTempDirectory("journal").toFile().apply { deleteOnExit() }
  private val saved = ByteArray(300_000) { (it * 31 + 7).toByte() }
  private val candidate = File(dir, "read-2.pdf").apply { writeBytes(saved) }
  private val original = File(dir, "read-1.pdf").apply { writeBytes(saved.copyOf(250_000)) }
  private val digest = ReplaceJournal.digest(saved.inputStream())
  private val journal = ReplaceJournal(File(dir, "save-staging"))
  private val entry = ReplaceJournal.Entry("a1", "content://p/document/set.pdf", "E-set.pdf", original.path, candidate.path,
    digest.first, digest.second, 1000)

  private fun target(bytes: ByteArray?) = Pair(
    { bytes?.size?.toLong() ?: throw FileNotFoundException("gone") },
    { bytes?.let { ReplaceJournal.digest(it.inputStream()) } },
  )

  private fun stateFor(targetBytes: ByteArray?, candidateDigest: Pair<Long, Long>? = digest): ReplaceJournal.State {
    val (length, read) = target(targetBytes)
    return ReplaceJournal.state(entry, candidateDigest, length, read)
  }

  @Test
  fun losingAccessAfterTruncationKeepsBothVersionsEvenWhenTheTabCloses() {
    val target = File(dir, "provider.pdf").apply { writeBytes(original.readBytes()) }
    val old = journal.keep(original)
    val next = journal.keep(candidate)
    val record = entry.copy(original = old.file.path, candidate = next.file.path)
    assertThrows(IllegalStateException::class.java) {
      journal.replaceOver(record, { target.outputStream() }) { out ->
        out.use { it.write(saved, 0, 100) }
        throw SecurityException("no read access")
      }
    }
    assertEquals(100L, target.length())
    assertEquals(record, journal.find(record.id))
    assertTrue(journal.pending(record))
    assertEquals(old.file, journal.release(old, dir))
    journal.discardRead(old.file)
    journal.discardRead(next.file)
    assertEquals(250_000L, old.file.length())
    assertEquals(digest, ReplaceJournal.digest(next.file.inputStream()))
    journal.remove(record.id)
    journal.discardRead(old.file)
    assertFalse(old.file.exists())
  }

  @Test
  fun deniedBeforeOpeningForWriteLeavesNoInterruptedSave() {
    assertThrows(SecurityException::class.java) {
      journal.replaceOver<Unit>(entry, { throw SecurityException("no write access") }) { error("no write") }
    }
    assertFalse(journal.anyFiles())
  }

  @Test
  fun theJournalIsPresentThroughReadbackAndRemovedOnlyOnSuccess() {
    journal.replaceOver(entry, { assertEquals(entry, journal.find(entry.id)) }) {
      assertEquals(entry, journal.find(entry.id))
    }
    assertFalse(journal.anyFiles())
  }

  @Test
  fun aBrokenJournalAlongsideAReadableOneAlsoProtectsOpenFiles() {
    journal.write(entry)
    val other = File(dir, "read-3.pdf").apply { writeBytes(saved) }
    File(dir, "save-staging/commit-broken.properties").writeText("uri=content://test")
    journal.discardRead(other)
    assertTrue(other.isFile)
  }

  @Test
  fun aDocumentThatHoldsTheNewFileIsDone() {
    assertEquals(ReplaceJournal.State.DONE, stateFor(saved.copyOf()))
  }

  @Test
  fun aDocumentCutShortIsInterrupted() {
    assertEquals(ReplaceJournal.State.INTERRUPTED, stateFor(saved.copyOf(120_000)))
    assertEquals(ReplaceJournal.State.INTERRUPTED, stateFor(ByteArray(0)))
    // Same length, other bytes (a copy that stopped writing in place).
    val torn = saved.copyOf().also { it[200_000] = (it[200_000] + 1).toByte() }
    assertEquals(ReplaceJournal.State.INTERRUPTED, stateFor(torn))
    // The provider does not know the length: the content decides.
    val unknown = ReplaceJournal.state(entry, digest, { -1L }, { ReplaceJournal.digest(saved.inputStream()) })
    assertEquals(ReplaceJournal.State.DONE, unknown)
  }

  @Test
  fun aDocumentNoLongerAccessibleOffersTheSavedVersion() {
    assertEquals(ReplaceJournal.State.INACCESSIBLE, stateFor(null))
    val revoked = ReplaceJournal.state(entry, digest, { throw SecurityException("no grant") }, { null })
    assertEquals(ReplaceJournal.State.INACCESSIBLE, revoked)
  }

  @Test
  fun withoutAnIntactNewFileNothingIsRestored() {
    assertEquals(ReplaceJournal.State.UNRESTORABLE, stateFor(saved.copyOf(10), candidateDigest = null))
    assertEquals(ReplaceJournal.State.UNRESTORABLE, stateFor(saved.copyOf(10), candidateDigest = Pair(digest.first, digest.second + 1)))
    assertEquals(ReplaceJournal.State.UNRESTORABLE, stateFor(null, candidateDigest = null))
    // A document that holds the new file is done even when the cached copy went.
    assertEquals(ReplaceJournal.State.DONE, stateFor(saved.copyOf(), candidateDigest = null))
  }

  @Test
  fun entriesAreKeptPerDocument() {
    journal.write(entry)
    val other = entry.copy(id = "b2", uri = "content://p/document/other.pdf", candidate = File(dir, "read-9.pdf").path, at = 2000)
    journal.write(other)
    assertEquals(listOf("a1", "b2"), journal.entries().map { it.id })
    assertEquals(listOf(entry), journal.forUri(entry.uri))
    assertEquals(listOf(other), journal.forUri(other.uri))
    assertTrue(journal.forUri("content://p/document/unrelated.pdf").isEmpty())
    assertEquals(setOf(original.path, candidate.path, other.candidate), journal.protectedPaths())
    journal.remove("a1")
    assertNull(journal.find("a1"))
    assertEquals(other, journal.find("b2"))
  }

  @Test
  fun anUnreadableJournalIsLeftAlone() {
    File(dir, "save-staging").mkdirs()
    File(File(dir, "save-staging"), "commit-x.properties").writeText("uri=content://p/d\nsize=notanumber\n")
    assertTrue(journal.entries().isEmpty())
    assertTrue(journal.anyFiles())
  }

  @Test
  fun aSaveAsksForTwiceTheSetAndAMargin() {
    val set = 300L * 1024 * 1024
    assertEquals(2 * set + SpaceCheck.MARGIN, SpaceCheck.needed(set))
    assertTrue(SpaceCheck.enough(SpaceCheck.needed(set), set))
    assertFalse(SpaceCheck.enough(SpaceCheck.needed(set) - 1, set))
    assertFalse(SpaceCheck.enough(set, set))
    val message = SpaceCheck.refusal(200L * 1024 * 1024, set)
    assertTrue(message, message.startsWith("not-enough-space ${SpaceCheck.needed(set)} ${200L * 1024 * 1024}:"))
    assertTrue(message, message.contains("664 MB") && message.contains("200 MB"))
  }

  @Test
  fun anOpenAsksForOneCopyOfTheSetAndTheMarginAndSaysSoPlainly() {
    val set = 300L * 1024 * 1024
    assertEquals(set + SpaceCheck.MARGIN, SpaceCheck.neededToOpen(set))
    assertTrue(SpaceCheck.enoughToOpen(SpaceCheck.neededToOpen(set), set))
    assertFalse(SpaceCheck.enoughToOpen(SpaceCheck.neededToOpen(set) - 1, set))
    val message = SpaceCheck.openRefusal(100L * 1024 * 1024, set)
    assertTrue(message, message.startsWith("not-enough-space-to-open ${SpaceCheck.neededToOpen(set)} ${100L * 1024 * 1024}:"))
    assertTrue(message, message.contains("364 MB") && message.contains("100 MB"))
    // No size from the provider: the copy ran out of room.
    assertTrue(SpaceCheck.openRefusal(5L * 1024 * 1024, 0).startsWith("not-enough-space-to-open 0 ${5L * 1024 * 1024}: the tablet needs more"))
    assertTrue(SpaceCheck.isNoSpace(java.io.IOException("write failed: ENOSPC (No space left on device)")))
    assertTrue(SpaceCheck.isNoSpace(RuntimeException("copy", java.io.IOException("No space left on device"))))
    assertFalse(SpaceCheck.isNoSpace(java.io.IOException("Permission denied")))
  }

  @Test
  fun aVersionIsMovedIntoTheJournalFolderUnderItsNameAndBackAfterTheReplace() {
    val keepDir = File(dir, "save-journal-move")
    val cache = File(dir, "read-staging-move").apply { mkdirs() }
    val journal = ReplaceJournal(keepDir)
    val staged = File(cache, "read-9.pdf").apply { writeBytes(saved) }
    val kept = journal.keep(staged)
    assertTrue(kept.moved)
    assertEquals(File(keepDir, "read-9.pdf"), kept.file)
    // The cache cleared meanwhile takes nothing of it.
    assertFalse(staged.exists())
    cache.listFiles()?.forEach { it.delete() }
    assertEquals(digest, ReplaceJournal.digest(kept.file.inputStream()))
    // The replace verified: back to the cache, the journal folder empty of it.
    val back = journal.release(kept, cache)!!
    assertEquals(File(cache, "read-9.pdf"), back)
    assertFalse(kept.file.exists())
    assertEquals(digest, ReplaceJournal.digest(back.inputStream()))
  }

  @Test
  fun whenNoRenameCanBeMadeACopyIsKeptOnlyWithRoomForItElseTheSaveStops() {
    val keepDir = File(dir, "save-journal-norename")
    val journal = ReplaceJournal(keepDir)
    val staged = File(dir, "read-8.pdf").apply { writeBytes(saved) }
    val noRename: (File, File) -> Unit = { _, _ -> throw java.nio.file.AccessDeniedException("no rename here") }
    // Room for the copy and the margin: a copy, the staged file left as it was.
    val copy = journal.keep(staged, move = noRename, usable = { saved.size + SpaceCheck.MARGIN })
    assertFalse(copy.moved)
    assertTrue(staged.isFile)
    assertEquals(digest, ReplaceJournal.digest(copy.file.inputStream()))
    // After the replace a copy is only removed (the staged file is the read).
    assertNull(journal.release(copy, dir))
    assertFalse(copy.file.exists())
    // No room: refused, nothing left behind.
    val refused = try {
      journal.keep(staged, move = noRename, usable = { saved.size + SpaceCheck.MARGIN - 1 }); null
    } catch (e: IllegalStateException) { e }
    assertTrue(refused!!.message!!.contains("no room to copy"))
    assertFalse(File(keepDir, "read-8.pdf").exists())
    assertTrue(staged.isFile)
  }

  @Test
  fun aKeptFileNoEntryNamesGoesAtStartOnlyOnceOldAndNeverWhileAJournalIsUnreadable() {
    val keepDir = File(dir, "save-journal-orphans")
    val journal = ReplaceJournal(keepDir)
    val named = journal.keep(File(dir, "read-5.pdf").apply { writeBytes(saved) }).file
    val orphan = journal.keep(File(dir, "read-6.pdf").apply { writeBytes(saved) }).file
    journal.write(entry.copy(id = "o1", candidate = named.path, original = ""))
    val now = System.currentTimeMillis()
    assertTrue("a young orphan stays", journal.removeOrphans(now, maxAgeMs = 60_000).isEmpty())
    orphan.setLastModified(now - ReplaceJournal.ORPHAN_AGE_MS - 1000)
    named.setLastModified(now - ReplaceJournal.ORPHAN_AGE_MS - 1000)
    // A journal file that cannot be read keeps everything.
    val broken = File(keepDir, "commit-broken.properties").apply { writeText("uri=content://x\n") }
    assertTrue(journal.removeOrphans(now).isEmpty())
    broken.delete()
    assertEquals(listOf(orphan.name), journal.removeOrphans(now).map { it.name })
    assertTrue("the version an entry names stays", named.isFile)
    assertFalse(orphan.exists())
  }

  @Test
  fun aJournalLeftInTheCacheMovesOverWithItsVersions() {
    val cache = ReplaceJournal(File(dir, "save-staging-old"))
    cache.write(entry.copy(id = "m1"))
    val kept = ReplaceJournal(File(dir, "save-journal-adopt"))
    assertEquals(1, kept.adoptFrom(cache))
    assertTrue(cache.entries().isEmpty())
    val moved = kept.find("m1")!!
    assertEquals(File(dir, "save-journal-adopt"), File(moved.candidate).parentFile)
    assertEquals(digest, ReplaceJournal.digest(File(moved.candidate).inputStream()))
    assertEquals(250_000L, File(moved.original).length())
  }

  @Test
  fun onlyASaveWithNothingToRestoreFromMayBeSettledByTheUser() {
    val e = ReplaceJournal.Entry("j", "content://p/doc", "E-set.pdf", "/kept/read-1.pdf", "/kept/read-2.pdf", 300L, 77L, 1L)
    // The saved version is intact: restored or exported, never dropped.
    assertFalse(ReplaceJournal.mayForget(e, Pair(300L, 77L)))
    // Gone, shorter, or not what was checked: nothing to restore from.
    assertTrue(ReplaceJournal.mayForget(e, null))
    assertTrue(ReplaceJournal.mayForget(e, Pair(120L, -1L)))
    assertTrue(ReplaceJournal.mayForget(e, Pair(300L, 78L)))
  }

  @Test
  fun aKeptVersionIsSharedUnderTheDocumentsName() {
    assertEquals("E-set.pdf", ReplaceJournal.shareName("E-set.pdf"))
    assertEquals("A_B_C.pdf", ReplaceJournal.shareName("A/B:C.pdf"))
    assertEquals("document.pdf", ReplaceJournal.shareName("  "))
    assertEquals(120, ReplaceJournal.shareName("x".repeat(300)).length)
  }
}

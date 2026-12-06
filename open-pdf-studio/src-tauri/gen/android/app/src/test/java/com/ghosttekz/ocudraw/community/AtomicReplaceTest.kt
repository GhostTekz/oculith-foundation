package com.ghosttekz.ocudraw.community

// The save swapped in beside the document (AtomicReplace) against a fake
// document provider: which documents it applies to, that the document's URI
// names the new version after it, and that a kill at every step leaves the
// document whole (the old version or the new one) and the next start
// finishing or putting back the swap.

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.nio.file.Files

/** A kill of the app (an Error, so no `catch (e: Exception)` in the save sees it). */
class Killed : Error("killed")

/**
 * A document provider in memory. `pathIds`: a document's ID is its folder's
 * ID, a slash and its name (local storage); else IDs are numbers that stay
 * (cloud providers). `renameKeepsId`: a rename keeps the ID even with
 * `pathIds` (a provider that names new files by their names only).
 */
class FakeStore(val pathIds: Boolean = true, var renameKeepsId: Boolean = !pathIds) : DocumentStore {
  class Node(var name: String, val parent: String?, var bytes: ByteArray?, var modified: Long) {
    val dir get() = bytes == null
  }

  val nodes = LinkedHashMap<String, Node>()
  private var clock = 1000L
  private var next = 1
  var canRename = true
  var canDelete = true
  var canCreate = true
  var findsPath = true
  var writable = true
  /** A write into a new file stops (the app is killed) after this many bytes. */
  var killWriteAfter = -1
  /** A write into a new file fails (no room) after this many bytes. */
  var failWriteAfter = -1
  /** Renames to this name fail. */
  var failRenameTo: String? = null
  var failDelete = false
  /** The tablet's own storage (else: a cloud provider, the downloads list). */
  var local = pathIds

  init {
    nodes["root"] = Node("root", null, null, 0)
    nodes[idFor("root", "Set")] = Node("Set", "root", null, 0)
  }

  val folderId get() = nodes.entries.first { it.value.name == "Set" }.key

  fun uri(id: String) = "content://fake/tree/root/document/$id"

  fun add(name: String, bytes: ByteArray): String {
    val id = idFor(folderId, name)
    nodes[id] = Node(name, folderId, bytes, ++clock)
    return uri(id)
  }

  /** Another app writes the document. */
  fun overwrite(uri: String, bytes: ByteArray) {
    nodes.getValue(documentId(uri)).apply { this.bytes = bytes; modified = ++clock }
  }

  fun named(name: String): Node? = nodes.values.firstOrNull { it.parent == folderId && it.name == name }

  fun folderNames(): Set<String> = nodes.values.filter { it.parent == folderId }.map { it.name }.toSet()

  private fun idFor(parent: String, name: String) = if (pathIds) "$parent/$name" else "n${next++}"

  private fun unique(parent: String?, name: String): String {
    if (nodes.values.none { it.parent == parent && it.name == name }) return name
    val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
    return name.substring(0, dot) + " (1)" + name.substring(dot)
  }

  private fun node(uri: String) = nodes[documentId(uri)] ?: throw FileNotFoundException(uri)

  override fun isTreeDocument(uri: String) = uri.startsWith("content://fake/tree/")
  override fun onLocalStorage(uri: String) = local
  override fun canWrite(uri: String) = writable
  override fun documentId(uri: String) = uri.substringAfter("/document/")

  override fun info(uri: String): DocInfo? {
    val n = nodes[documentId(uri)] ?: return null
    return DocInfo(uri, documentId(uri), n.name, n.bytes?.size?.toLong() ?: 0L, n.modified, n.dir,
      canWrite = !n.dir, canRename = canRename, canDelete = canDelete, canCreate = n.dir && canCreate)
  }

  override fun parent(uri: String): String? = if (!findsPath) null else node(uri).parent?.let { uri(it) }

  override fun child(parent: String, name: String): String? =
    nodes.entries.firstOrNull { it.value.parent == documentId(parent) && it.value.name == name }?.let { uri(it.key) }

  override fun create(parent: String, mime: String, name: String): String {
    val p = documentId(parent)
    val n = unique(p, name)
    val id = idFor(p, n)
    nodes[id] = Node(n, p, ByteArray(0), ++clock)
    return uri(id)
  }

  override fun rename(uri: String, name: String): String {
    if (name == failRenameTo) throw IllegalStateException("rename refused")
    val id = documentId(uri)
    val n = node(uri)
    val newName = unique(n.parent, name)
    if (!pathIds || renameKeepsId) {
      n.name = newName
      return uri
    }
    val newId = "${n.parent}/$newName"
    nodes.remove(id)
    nodes[newId] = Node(newName, n.parent, n.bytes, n.modified)
    return uri(newId)
  }

  override fun delete(uri: String) {
    if (failDelete) throw IllegalStateException("delete refused")
    nodes.remove(documentId(uri)) ?: throw FileNotFoundException(uri)
  }

  override fun write(uri: String, from: File) {
    val n = node(uri)
    val bytes = from.readBytes()
    if (killWriteAfter >= 0) {
      n.bytes = bytes.copyOf(minOf(killWriteAfter, bytes.size))
      throw Killed()
    }
    if (failWriteAfter >= 0) {
      n.bytes = bytes.copyOf(minOf(failWriteAfter, bytes.size))
      throw IOException("write failed: ENOSPC (No space left on device)")
    }
    n.bytes = bytes
    n.modified = ++clock
  }

  override fun digest(uri: String): Pair<Long, Long> = ReplaceJournal.digest(node(uri).bytes!!.inputStream())
}

class AtomicReplaceTest {
  private val dir: File = Files.createTempDirectory("atomic").toFile().apply { deleteOnExit() }
  private val old = ByteArray(250_000) { (it * 17 + 3).toByte() }
  private val new = old + ByteArray(50_000) { (it * 29 + 11).toByte() }
  private val candidate = File(dir, "read-new.pdf").apply { writeBytes(new) }
  private val digest = ReplaceJournal.digest(new.inputStream())
  private val journal = ReplaceJournal(File(dir, "save-staging"))

  private fun entryFor(swap: AtomicReplace, uri: String, tag: String = "t1") =
    swap.plan(uri, tag).entry("s1", "", candidate.path, digest.first, digest.second, 1)

  /** What the document's name holds: "old", "new", "none", or "CUT" (anything else). */
  private fun underName(store: FakeStore): String {
    val n = store.named("E-set.pdf") ?: return "none"
    return when {
      n.bytes.contentEquals(old) -> "old"
      n.bytes.contentEquals(new) -> "new"
      else -> "CUT"
    }
  }

  private fun assertSavedCleanly(store: FakeStore, uri: String) {
    assertArrayEquals(new, store.nodes[store.documentId(uri)]?.bytes)
    assertEquals(setOf("E-set.pdf"), store.folderNames())
  }

  // ── Where it applies ──────────────────────────────────────────────────────

  @Test
  fun aDocumentInASetFolderOnLocalStorageIsSwapped() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    val plan = AtomicReplace(store, journal).plan(uri, "t1")
    assertEquals(store.uri(store.folderId), plan.parent)
    assertEquals(".E-set.pdf.t1.new", plan.sibling)
    assertEquals(".E-set.pdf.t1.old", plan.backup)
    assertEquals(old.size.toLong(), plan.originalSize)
  }

  private fun assertUnsupported(store: FakeStore, uri: String, why: String) {
    try {
      AtomicReplace(store, journal).plan(uri)
      fail("expected the old way: $why")
    } catch (e: AtomicReplace.Unsupported) {
      assertTrue("${e.message} should say $why", e.message!!.contains(why))
    }
  }

  @Test
  fun aDocumentPickedOnItsOwnOnLocalStorageWouldBeSwappedFromASetFolder() {
    val own = { s: FakeStore -> s.add("E-set.pdf", old).replace("/tree/root/", "/") }
    // Picked on its own, on the tablet's storage: the hint applies.
    FakeStore().let { s -> assertTrue(AtomicReplace(s, journal).folderWouldSwap(own(s))) }
    // Already opened from a set folder: it is swapped; nothing to hint at.
    FakeStore().let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap(s.add("E-set.pdf", old))) }
    // Anywhere a set folder would not get it the swap either: no hint.
    FakeStore(pathIds = false).let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap(own(s))) }
    FakeStore().apply { local = false }.let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap(own(s))) }
    FakeStore().apply { canRename = false }.let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap(own(s))) }
    FakeStore().apply { canDelete = false }.let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap(own(s))) }
    FakeStore().apply { writable = false }.let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap(own(s))) }
    FakeStore().let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap(s.add("E set?.pdf", old).replace("/tree/root/", "/"))) }
    // A document that is not there (or a provider that does not answer): no hint, no error.
    FakeStore().let { s -> assertFalse(AtomicReplace(s, journal).folderWouldSwap("content://fake/document/root/Set/none.pdf")) }
  }

  @Test
  fun everythingElseIsReplacedTheOldWay() {
    FakeStore().let { s -> assertUnsupported(s, s.add("E-set.pdf", old).replace("/tree/root/", "/"), "opened on its own") }
    FakeStore().apply { writable = false }.let { s -> assertUnsupported(s, s.add("E-set.pdf", old), "no write access") }
    FakeStore().apply { canRename = false }.let { s -> assertUnsupported(s, s.add("E-set.pdf", old), "rename and delete") }
    FakeStore().apply { canDelete = false }.let { s -> assertUnsupported(s, s.add("E-set.pdf", old), "rename and delete") }
    FakeStore().apply { findsPath = false }.let { s -> assertUnsupported(s, s.add("E-set.pdf", old), "folder is not known") }
    FakeStore().apply { canCreate = false }.let { s -> assertUnsupported(s, s.add("E-set.pdf", old), "does not take new files") }
    // Cloud providers keep their IDs: the URI would not follow the name.
    FakeStore(pathIds = false).let { s -> assertUnsupported(s, s.add("E-set.pdf", old), "by their names") }
    // Names a rename would not give back exactly.
    FakeStore().let { s -> assertUnsupported(s, s.add("E:set.pdf", old), "given back exactly") }
    FakeStore().let { s -> assertUnsupported(s, s.add("E-set.pdf.", old), "given back exactly") }
    FakeStore().let { s -> assertUnsupported(s, s.add("E-set\u0001.pdf", old), "given back exactly") }
    // Nothing was created anywhere.
    assertTrue(journal.entries().isEmpty())
  }

  @Test
  fun theTemporaryNamesFitALongName() {
    val long = "Ü".repeat(120) + ".pdf"
    assertTrue(AtomicReplace.safeName(long))
    val store = FakeStore()
    val plan = AtomicReplace(store, journal).plan(store.add(long, old), "abcdef12")
    for (name in listOf(plan.sibling, plan.backup)) {
      assertTrue(name, name.toByteArray(Charsets.UTF_8).size <= 255)
      assertTrue(AtomicReplace.safeName(name))
    }
    // A character outside the BMP is never cut in half.
    val emoji = "📐".repeat(60)
    assertEquals(emoji.substring(0, 100), AtomicReplace.shortened(emoji))
  }

  // ── The swap, and the document's URI ──────────────────────────────────────

  @Test
  fun theSameUriNamesTheNewVersionAndNothingIsLeftBehind() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    val swap = AtomicReplace(store, journal)
    swap.replace(entryFor(swap, uri), candidate)
    // The tab's and the recent list's URI is the document's, holding the new version.
    assertEquals("E-set.pdf", store.info(uri)?.name)
    assertSavedCleanly(store, uri)
    assertTrue(journal.entries().isEmpty())
    assertFalse(File(dir, "save-staging").listFiles().orEmpty().any { it.name.startsWith("part-") })
  }

  @Test
  fun aProviderThatKeepsIdsOnRenameGetsTheDocumentBackAndTheOldWay() {
    // New files are named by their names, but a rename keeps the ID: after a
    // swap the document's URI would name the old version. Seen at the first
    // rename and undone.
    val store = FakeStore(pathIds = true, renameKeepsId = true)
    val uri = store.add("E-set.pdf", old)
    val swap = AtomicReplace(store, journal)
    try {
      swap.replace(entryFor(swap, uri), candidate)
      fail("expected the old way")
    } catch (e: AtomicReplace.Unsupported) {
      assertTrue(e.message!!, e.message!!.contains("keeps a document's ID"))
    }
    assertEquals("E-set.pdf", store.info(uri)?.name)
    assertArrayEquals(old, store.nodes[store.documentId(uri)]?.bytes)
    assertEquals(setOf("E-set.pdf"), store.folderNames())
    assertTrue(journal.entries().isEmpty())
  }

  @Test
  fun noRoomBesideTheDocumentLeavesItAsItWas() {
    val store = FakeStore().apply { failWriteAfter = 70_000 }
    val uri = store.add("E-set.pdf", old)
    val swap = AtomicReplace(store, journal)
    try {
      swap.replace(entryFor(swap, uri), candidate)
      fail("expected the old way")
    } catch (e: AtomicReplace.Unsupported) {
      assertTrue(e.message!!, e.message!!.contains("ENOSPC"))
    }
    assertEquals("old", underName(store))
    assertEquals(setOf("E-set.pdf"), store.folderNames())
    assertTrue(journal.entries().isEmpty())
  }

  @Test
  fun aNameTakenWhileSavingKeepsBothVersionsAndAsks() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    // Another app creates a file under the document's name the moment it is free.
    val swap = AtomicReplace(store, journal) { step ->
      if (step == AtomicReplace.Step.ORIGINAL_RENAMED) store.add("E-set.pdf", ByteArray(10))
    }
    try {
      swap.replace(entryFor(swap, uri), candidate)
      fail("expected a failure")
    } catch (e: AtomicReplace.Unfinished) {
      // The old version could not go back under its taken name: the journal keeps it.
      assertTrue(journal.entries().isNotEmpty())
    }
    // Nothing whole was lost: the old version aside, the new one beside it.
    val restart = AtomicReplace(store, journal)
    val outcome = restart.recover(journal.entries().single(), digest)
    assertTrue(outcome is AtomicReplace.Outcome.Ask)
    assertNotNull(store.named(".E-set.pdf.t1.old"))
  }

  @Test
  fun anOldVersionThatCannotBeDeletedIsDeletedAtTheNextStart() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    val swap = AtomicReplace(store, journal) { step ->
      if (step == AtomicReplace.Step.SIBLING_RENAMED) store.failDelete = true
    }
    try {
      swap.replace(entryFor(swap, uri), candidate)
      fail("expected the leftover")
    } catch (_: AtomicReplace.Leftover) {
      // saved
    }
    assertEquals("new", underName(store))
    store.failDelete = false
    assertEquals(AtomicReplace.Outcome.Finished, AtomicReplace(store, journal).recover(journal.entries().single(), digest))
    assertSavedCleanly(store, uri)
  }

  // ── A kill at every step ──────────────────────────────────────────────────

  private val steps = AtomicReplace.Step.values().toList()

  /** Runs a save killed at `step` (null: killed while the new file is written). */
  private fun killedAt(step: AtomicReplace.Step?, store: FakeStore, uri: String): ReplaceJournal.Entry {
    if (step == null) store.killWriteAfter = 120_000
    val swap = AtomicReplace(store, journal) { if (it == step) throw Killed() }
    try {
      swap.replace(entryFor(swap, uri), candidate)
      fail("not killed at $step")
    } catch (_: Killed) {
      // the app is gone
    }
    store.killWriteAfter = -1
    return journal.entries().single()
  }

  @Test
  fun aKillAtAnyStepNeverLeavesTheDocumentCut() {
    for (step in listOf<AtomicReplace.Step?>(null) + steps) {
      journal.entries().forEach { journal.remove(it.id) }
      val store = FakeStore()
      val uri = store.add("E-set.pdf", old)
      killedAt(step, store, uri)
      val held = underName(store)
      val expected = when (step) {
        AtomicReplace.Step.SIBLING_RENAMED, AtomicReplace.Step.BACKUP_DELETED -> "new"
        // Between the two renames: both versions whole under their temporary names.
        AtomicReplace.Step.ORIGINAL_RENAMED -> "none"
        else -> "old"
      }
      assertEquals("after a kill at ${step ?: "a partial write"}", expected, held)
      if (held == "none") {
        assertArrayEquals(old, store.named(".E-set.pdf.t1.old")?.bytes)
        assertArrayEquals(new, store.named(".E-set.pdf.t1.new")?.bytes)
      }
    }
  }

  @Test
  fun theNextStartFinishesTheSaveFromAnyStepWithoutAsking() {
    for (step in listOf<AtomicReplace.Step?>(null) + steps) {
      journal.entries().forEach { journal.remove(it.id) }
      val store = FakeStore()
      val uri = store.add("E-set.pdf", old)
      val e = killedAt(step, store, uri)
      val outcome = AtomicReplace(store, journal).recover(e, digest)
      assertEquals("recovery after a kill at ${step ?: "a partial write"}", AtomicReplace.Outcome.Finished, outcome)
      assertSavedCleanly(store, uri)
    }
  }

  @Test
  fun withTheCachedNewFileGoneTheSaveIsFinishedOnlyFromAWholeNewFileBesideIt() {
    for (step in listOf<AtomicReplace.Step?>(null) + steps) {
      journal.entries().forEach { journal.remove(it.id) }
      val store = FakeStore()
      val uri = store.add("E-set.pdf", old)
      val e = killedAt(step, store, uri)
      val outcome = AtomicReplace(store, journal).recover(e, null)
      val label = "a kill at ${step ?: "a partial write"} and the cache cleared"
      when (step) {
        null, AtomicReplace.Step.JOURNALED, AtomicReplace.Step.SIBLING_CREATED -> {
          // Nothing whole to finish with: the old version stays, nothing to ask.
          assertEquals(label, AtomicReplace.Outcome.RolledBack, outcome)
          assertEquals(label, "old", underName(store))
          assertEquals(label, setOf("E-set.pdf"), store.folderNames())
        }
        else -> {
          assertEquals(label, AtomicReplace.Outcome.Finished, outcome)
          assertSavedCleanly(store, uri)
        }
      }
    }
  }

  @Test
  fun aDocumentChangedByAnotherAppMeanwhileIsAskedAbout() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    val e = killedAt(AtomicReplace.Step.SIBLING_VERIFIED, store, uri)
    val theirs = ByteArray(260_000) { 5 }
    store.overwrite(uri, theirs)
    val outcome = AtomicReplace(store, journal).recover(e, digest)
    assertEquals(ReplaceJournal.State.INTERRUPTED, (outcome as AtomicReplace.Outcome.Ask).state)
    // Their version is untouched; the journal stays for the question.
    assertArrayEquals(theirs, store.named("E-set.pdf")?.bytes)
    assertNotNull(journal.find(e.id))
  }

  @Test
  fun aNameTakenAfterTheKillIsAskedAbout() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    val e = killedAt(AtomicReplace.Step.ORIGINAL_RENAMED, store, uri)
    store.add("E-set.pdf", ByteArray(10))
    val outcome = AtomicReplace(store, journal).recover(e, digest)
    assertTrue(outcome is AtomicReplace.Outcome.Ask)
    // Nothing removed: the old version aside, the new one beside it.
    assertArrayEquals(old, store.named(".E-set.pdf.t1.old")?.bytes)
    assertArrayEquals(new, store.named(".E-set.pdf.t1.new")?.bytes)
  }

  @Test
  fun aDocumentGoneFromItsFolderOffersTheNewVersion() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    val e = killedAt(AtomicReplace.Step.SIBLING_VERIFIED, store, uri)
    store.delete(uri)
    val outcome = AtomicReplace(store, journal).recover(e, digest)
    assertEquals(ReplaceJournal.State.INACCESSIBLE, (outcome as AtomicReplace.Outcome.Ask).state)
  }

  @Test
  fun aSwapThatKeepsFailingIsAskedAboutAfterTwoTries() {
    val store = FakeStore()
    val uri = store.add("E-set.pdf", old)
    var e = killedAt(AtomicReplace.Step.SIBLING_VERIFIED, store, uri)
    store.failRenameTo = ".E-set.pdf.t1.old"
    repeat(AtomicReplace.MAX_ATTEMPTS) {
      val outcome = AtomicReplace(store, journal).recover(e, digest)
      assertTrue(outcome is AtomicReplace.Outcome.Ask)
      assertEquals("old", underName(store))
      e = journal.find(e.id)!!
    }
    assertEquals(AtomicReplace.MAX_ATTEMPTS, e.attempts)
    val last = AtomicReplace(store, journal).recover(e, digest) as AtomicReplace.Outcome.Ask
    assertTrue(last.why, last.why.contains("failed"))
    // Once the provider renames again, a restart finishes it.
    store.failRenameTo = null
    val reset = e.copy(attempts = 0)
    journal.write(reset)
    assertEquals(AtomicReplace.Outcome.Finished, AtomicReplace(store, journal).recover(reset, digest))
    assertSavedCleanly(store, uri)
  }

  @Test
  fun aKillWhileRecoveringIsRecoveredToo() {
    for (step in steps) {
      journal.entries().forEach { journal.remove(it.id) }
      val store = FakeStore()
      val uri = store.add("E-set.pdf", old)
      val e = killedAt(null, store, uri)
      // The start rewrites the new file from the cache and is killed again.
      try {
        AtomicReplace(store, journal) { if (it == step) throw Killed() }.recover(e, digest)
        fail("not killed at $step")
      } catch (_: Killed) {
        // gone again
      }
      assertTrue("a kill at $step while recovering", underName(store) in setOf("old", "new", "none"))
      val again = journal.entries().single()
      assertEquals(AtomicReplace.Outcome.Finished, AtomicReplace(store, journal).recover(again, digest))
      assertSavedCleanly(store, uri)
    }
  }

  // ── The journal ───────────────────────────────────────────────────────────

  @Test
  fun aSwapJournalKeepsItsStepsAndAReplaceJournalReadsAsBefore() {
    val store = FakeStore()
    val swap = AtomicReplace(store, journal)
    val e = entryFor(swap, store.add("E-set.pdf", old)).copy(attempts = 1)
    journal.write(e)
    assertEquals(e, journal.find("s1"))
    val plain = ReplaceJournal.Entry("r1", "content://p/document/x.pdf", "x.pdf", "a", "b", 1, 2, 3)
    journal.write(plain)
    assertEquals(plain, journal.find("r1"))
    assertFalse(journal.find("r1")!!.swap)
    // A swap journal without its names is not trusted (and keeps every staged file).
    File(File(dir, "save-staging"), "commit-bad.properties").writeText("uri=u\ncandidate=c\nsize=1\ncrc=2\nmode=swap\n")
    assertNull(journal.find("bad"))
    assertTrue(journal.anyFiles())
  }
}

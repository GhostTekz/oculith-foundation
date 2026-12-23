package com.ghosttekz.ocudraw.community

// The journal of a save by range (DocumentPlugin.appendCommit): written just
// before the document is replaced with the checked new file, removed once the
// document holds it. One that is still there names a replace that may have
// been cut off; its files (the new version and the version before it) stay
// until the document verifies (state DONE) or is restored from the new file.
//
// A save swapped in beside the document (AtomicReplace, mode "swap") keeps
// the same journal, plus the folder and the two temporary names it uses: the
// new version written beside the document, and the name the document has
// while the new version takes its place.
//
// The journal and the two versions it names live in a folder the system does
// not clear (the app's no-backup files, not its cache, which Android may
// empty when storage runs low). The versions are moved there by a rename
// (the cache and the no-backup files are folders of the app's own data, on
// one filesystem: no copy, no extra room; Android does not let an app make
// hard links), keeping their names, and synced before the first byte of the
// replace; where a rename fails, a copy is made only if the folder's volume
// has room for it and the margin, else the save stops before the document is
// touched. After a replace that verifies they move back to the cache.
// Cleanup: an entry and its files go once the document verifies (DONE,
// checked whenever the interrupted saves are listed: at start and when the
// document opens) or is restored; a file here that no entry names (a save
// cut off before its journal was written) goes at start once it is older
// than ORPHAN_AGE_MS. Nothing else is ever removed here.
// Plain JVM code (java.util.Properties, java.nio, no Android classes), so the
// decisions run in the unit tests.

import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.util.Properties
import java.util.zip.CRC32

class ReplaceJournal(private val dir: File) {
  data class Entry(
    val id: String,
    val uri: String,
    val name: String,
    /** The document as it was (the staged copy the save started from). */
    val original: String,
    /** The checked new file the document is replaced with. */
    val candidate: String,
    val size: Long,
    val crc: Long,
    val at: Long,
    /** "replace" (truncated and copied over) or "swap" (AtomicReplace). */
    val mode: String = MODE_REPLACE,
    /** Swap: the folder of the document (a document URI under the same tree grant). */
    val parent: String = "",
    /** Swap: the name of the new version while it is written beside the document. */
    val sibling: String = "",
    /** Swap: the name of the document while the new version takes its place. */
    val backup: String = "",
    /** Swap: the document's length and last change when the save began (-1, 0: unknown). */
    val originalSize: Long = -1,
    val originalModified: Long = 0,
    /** Swap: how often the next start tried to finish it. */
    val attempts: Int = 0,
  ) {
    val swap: Boolean get() = mode == MODE_SWAP
  }

  enum class State {
    /** The document holds the new file: the replace finished; the journal can go. */
    DONE,
    /** The document differs from the new file, which is intact: offer to restore it. */
    INTERRUPTED,
    /** The document cannot be opened (no grant, gone, provider away); the new file is intact: offer it as an export. */
    INACCESSIBLE,
    /** The new file is missing or not what was checked: nothing to restore from; keep what is there. */
    UNRESTORABLE,
  }

  private fun fileOf(id: String) = File(dir, "commit-$id.properties")

  /**
   * Writes the entry and syncs it to storage before the document is touched.
   * It is written beside its place and renamed into it, so a kill while it
   * is written leaves the entry as it was (or none), never half of one.
   */
  fun write(e: Entry): File {
    dir.mkdirs()
    val p = Properties()
    p.setProperty("uri", e.uri)
    p.setProperty("name", e.name)
    p.setProperty("original", e.original)
    p.setProperty("candidate", e.candidate)
    p.setProperty("size", e.size.toString())
    p.setProperty("crc", e.crc.toString())
    p.setProperty("at", e.at.toString())
    if (e.swap) {
      p.setProperty("mode", e.mode)
      p.setProperty("parent", e.parent)
      p.setProperty("sibling", e.sibling)
      p.setProperty("backup", e.backup)
      p.setProperty("originalSize", e.originalSize.toString())
      p.setProperty("originalModified", e.originalModified.toString())
      p.setProperty("attempts", e.attempts.toString())
    }
    val f = fileOf(e.id)
    val part = File(dir, "part-${e.id}")
    FileOutputStream(part).use { out ->
      p.store(out, null)
      out.fd.sync()
    }
    if (!part.renameTo(f)) {
      part.delete()
      throw java.io.IOException("the save journal could not be written")
    }
    syncFolder()
    return f
  }

  /**
   * Opening a provider for write may truncate the drawing immediately. Only
   * a denial at open is a plain read-only refusal. If access is lost later,
   * keep the recovery files through the next start, including on readback.
   * A restore uses its existing entry and a whole-file write has no entry.
   */
  fun <T> replaceOver(entry: Entry?, open: () -> T, writeAndVerify: (T) -> Unit) {
    if (entry != null) {
      try {
        write(entry)
      } catch (e: Exception) {
        throw IllegalStateException("the save journal could not be written (${e.message}); the document was left as it was", e)
      }
    }
    val target = try {
      open()
    } catch (e: SecurityException) {
      if (entry != null) remove(entry.id)
      throw e
    }
    try {
      writeAndVerify(target)
    } catch (e: SecurityException) {
      throw IllegalStateException("Access was lost before the save could be verified. A copy was kept.", e)
    }
    if (entry != null) remove(entry.id)
  }

  /** A version kept here: where it is now, and whether it was moved (else copied). */
  data class Kept(val file: File, val moved: Boolean)

  /**
   * `file` kept in this folder under its own name, the folder synced: moved
   * by a rename, or where that fails, copied when `usable()` (the folder's
   * free bytes) leaves room for it and SpaceCheck.MARGIN. Throws when it can
   * be neither (then no safe copy is kept, and the save must not start
   * replacing the document). `move` and `usable` are the system's, given
   * here by the tests.
   */
  fun keep(
    file: File,
    move: (File, File) -> Unit = { from, to -> Files.move(from.toPath(), to.toPath(), StandardCopyOption.ATOMIC_MOVE) },
    usable: () -> Long = { dir.usableSpace },
  ): Kept {
    dir.mkdirs()
    val target = File(dir, file.name)
    val kept = try {
      move(file, target)
      Kept(target, moved = true)
    } catch (moveFailed: Exception) {
      if (usable() < file.length() + SpaceCheck.MARGIN) {
        throw IllegalStateException("the version could not be moved (${moveFailed.message}) and there is no room to copy it")
      }
      Files.copy(file.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
      FileOutputStream(target, true).use { it.fd.sync() }
      Kept(target, moved = false)
    }
    syncFolder()
    return kept
  }

  /** A version kept here moved back to `to` (the cache) after its replace verified; a copy is just removed. */
  fun release(kept: Kept, to: File): File? {
    // A retry may reuse the original kept by an earlier interrupted save.
    if (protectedPaths()?.contains(kept.file.path) != false) return if (kept.moved) kept.file else null
    if (!kept.moved) { kept.file.delete(); return null }
    val back = File(to, kept.file.name)
    return try {
      Files.move(kept.file.toPath(), back.toPath(), StandardCopyOption.ATOMIC_MOVE)
      back
    } catch (_: Exception) {
      kept.file
    }
  }

  /** The folder's entries made durable (a directory sync; best effort where the system has none). */
  private fun syncFolder() {
    try { FileChannel.open(dir.toPath(), StandardOpenOption.READ).use { it.force(true) } } catch (_: Exception) { /* no directory sync here */ }
  }

  /**
   * Kept files no readable entry names and older than `maxAgeMs` (a save cut
   * off between its links and its journal): removed, and returned. Nothing is
   * removed while a journal file cannot be read (it may name them).
   */
  fun removeOrphans(now: Long, maxAgeMs: Long = ORPHAN_AGE_MS): List<File> {
    val named = protectedPaths() ?: return emptyList()
    return dir.listFiles { f -> f.isFile && !f.name.startsWith("commit-") }.orEmpty()
      .filter { it.path !in named && now - it.lastModified() > maxAgeMs }
      .filter { it.delete() }
  }

  /**
   * The entries of an earlier journal folder (the cache, before this one),
   * moved here with their versions linked in; the old entry goes once the new
   * one is written. Returns how many moved.
   */
  fun adoptFrom(old: ReplaceJournal): Int {
    var moved = 0
    for (e in old.entries()) {
      val original = File(e.original).takeIf { it.isFile }?.let { try { keep(it).file.path } catch (_: Exception) { it.path } } ?: e.original
      val candidate = File(e.candidate).takeIf { it.isFile }?.let { try { keep(it).file.path } catch (_: Exception) { it.path } } ?: e.candidate
      write(e.copy(original = original, candidate = candidate))
      old.remove(e.id)
      moved++
    }
    return moved
  }

  /** Every readable entry, oldest first. An unreadable journal file is left alone. */
  fun entries(): List<Entry> = dir.listFiles { f -> f.name.startsWith("commit-") && f.name.endsWith(".properties") }
    .orEmpty().mapNotNull { f ->
      try {
        val p = Properties()
        f.inputStream().use { p.load(it) }
        Entry(
          id = f.name.removePrefix("commit-").removeSuffix(".properties"),
          uri = p.getProperty("uri") ?: return@mapNotNull null,
          name = p.getProperty("name") ?: "",
          original = p.getProperty("original") ?: "",
          candidate = p.getProperty("candidate") ?: return@mapNotNull null,
          size = p.getProperty("size")?.toLongOrNull() ?: return@mapNotNull null,
          crc = p.getProperty("crc")?.toLongOrNull() ?: return@mapNotNull null,
          at = p.getProperty("at")?.toLongOrNull() ?: 0L,
          mode = p.getProperty("mode") ?: MODE_REPLACE,
          parent = p.getProperty("parent") ?: "",
          sibling = p.getProperty("sibling") ?: "",
          backup = p.getProperty("backup") ?: "",
          originalSize = p.getProperty("originalSize")?.toLongOrNull() ?: -1L,
          originalModified = p.getProperty("originalModified")?.toLongOrNull() ?: 0L,
          attempts = p.getProperty("attempts")?.toIntOrNull() ?: 0,
        ).takeIf { !it.swap || (it.parent.isNotEmpty() && it.sibling.isNotEmpty() && it.backup.isNotEmpty()) }
      } catch (_: Exception) {
        null
      }
    }.sortedBy { it.at }

  fun forUri(uri: String): List<Entry> = entries().filter { it.uri == uri }

  fun find(id: String): Entry? = entries().firstOrNull { it.id == id }

  fun remove(id: String) {
    fileOf(id).delete()
  }

  /** A journal still on disk must protect its files even if it cannot be parsed. */
  fun pending(entry: Entry): Boolean = fileOf(entry.id).exists()

  /** Null means at least one entry could not be read. In that case keep all versions. */
  fun protectedPaths(): Set<String>? {
    if (!dir.exists()) return emptySet()
    val files = dir.listFiles { f -> f.name.startsWith("commit-") } ?: return null
    if (files.isEmpty()) return emptySet()
    val records = entries()
    if (records.size != files.size) return null
    return records.flatMap { listOf(it.original, it.candidate) }.filter { it.isNotEmpty() }.toSet()
  }

  /** A tab may close with its working copy still needed for recovery. */
  fun discardRead(file: File) {
    if (protectedPaths()?.contains(file.path) == false) file.delete()
  }

  /** Whether any journal file exists, readable or not (an unreadable one keeps everything). */
  fun anyFiles(): Boolean = dir.listFiles { f -> f.name.startsWith("commit-") }.orEmpty().isNotEmpty()

  companion object {
    const val MODE_REPLACE = "replace"
    const val MODE_SWAP = "swap"

    /**
     * The folder, in the app's no-backup files, of the journal and the two
     * versions each entry names. res/xml/file_paths.xml names the same folder:
     * a kept version reaches the share sheet through the FileProvider.
     */
    const val KEEP_FOLDER = "save-journal"

    /** The folder, in the app's no-backup files, of the staged copies of open documents. */
    const val READ_FOLDER = "read-staging"

    /** A kept file older than this that no entry names is removed at start. */
    const val ORPHAN_AGE_MS = 24L * 60 * 60 * 1000

    /**
     * Whether the user may settle an entry without a restore: only when its
     * new file is gone or not what was checked (`candidate`: its length and
     * CRC-32, null when gone). An intact saved version is never dropped.
     */
    fun mayForget(e: Entry, candidate: Pair<Long, Long>?): Boolean = candidate != Pair(e.size, e.crc)

    /** The document's name as a file name for the share sheet. */
    fun shareName(name: String): String =
      name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").take(120).ifBlank { "document.pdf" }

    /** Length and CRC-32 of a stream, read to its end and closed. */
    fun digest(input: InputStream): Pair<Long, Long> = input.use { s ->
      val crc = CRC32()
      val buf = ByteArray(256 * 1024)
      var total = 0L
      while (true) {
        val n = s.read(buf)
        if (n < 0) break
        crc.update(buf, 0, n)
        total += n
      }
      Pair(total, crc.value)
    }

    /**
     * What an entry means now. `candidate`: length and CRC-32 of its new file,
     * or null when that file is gone. `targetLength`: the document's length as
     * its provider reports it (-1: unknown), or null when it cannot be opened;
     * `targetDigest` reads the whole document (only asked when the length
     * matches or is unknown).
     */
    fun state(e: Entry, candidate: Pair<Long, Long>?, targetLength: () -> Long?, targetDigest: () -> Pair<Long, Long>?): State {
      val length = try { targetLength() } catch (_: Exception) { null }
      val target = when {
        length == null -> null
        length >= 0 && length != e.size -> Pair(length, -1L)
        else -> try { targetDigest() } catch (_: Exception) { null }
      }
      if (target != null && target == Pair(e.size, e.crc)) return State.DONE
      if (candidate == null || candidate != Pair(e.size, e.crc)) return State.UNRESTORABLE
      return if (target == null) State.INACCESSIBLE else State.INTERRUPTED
    }
  }
}

/** Free app-cache space a save by range needs before it starts. */
object SpaceCheck {
  /** The margin kept free beyond the two copies (the journal, the WebView, other apps). */
  const val MARGIN = 64L * 1024 * 1024

  /**
   * About twice the set: the new staged copy of it, plus room for the
   * document's provider to write the new version when it shares the storage.
   */
  fun needed(setBytes: Long): Long = 2 * setBytes + MARGIN

  fun enough(freeBytes: Long, setBytes: Long): Boolean = freeBytes >= needed(setBytes)

  /** The refusal the page shows (platform.js reads the two numbers). */
  fun refusal(freeBytes: Long, setBytes: Long): String =
    "not-enough-space ${needed(setBytes)} $freeBytes: the tablet needs ${mb(needed(setBytes))} MB of free space to save this set, and has ${mb(freeBytes)} MB"

  /** Opening stages one copy of the set (DocumentPlugin.readBegin), plus the margin. */
  fun neededToOpen(setBytes: Long): Long = setBytes + MARGIN

  fun enoughToOpen(freeBytes: Long, setBytes: Long): Boolean = freeBytes >= neededToOpen(setBytes)

  /**
   * The refusal of an open (loader.js reads the two numbers); `setBytes` 0
   * when the provider gave no size and the copy ran out of room.
   */
  fun openRefusal(freeBytes: Long, setBytes: Long): String {
    val needed = if (setBytes > 0) neededToOpen(setBytes) else 0L
    return "not-enough-space-to-open $needed $freeBytes: the tablet needs " +
      (if (needed > 0) "${mb(needed)} MB" else "more") + " of free space to open this set, and has ${mb(freeBytes)} MB"
  }

  /** Whether an exception is the storage running out of room (ENOSPC). */
  fun isNoSpace(e: Throwable?): Boolean {
    var t = e
    while (t != null) {
      val m = t.message ?: ""
      if (m.contains("ENOSPC") || m.contains("No space left", ignoreCase = true)) return true
      t = t.cause
    }
    return false
  }

  private fun mb(bytes: Long) = (bytes + 1024 * 1024 - 1) / (1024 * 1024)
}

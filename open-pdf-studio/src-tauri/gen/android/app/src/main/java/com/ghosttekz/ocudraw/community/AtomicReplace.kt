package com.ghosttekz.ocudraw.community

// A save that never cuts the document short: the new version is written
// beside the document (a new file in the same folder, under a temporary
// name), read back and compared, and only then put in its place by two
// renames: the document to a second temporary name, the new version to the
// document's name; the old version is then deleted. The document's bytes are
// never truncated or written over.
//
// Where it applies: a document opened from a set folder (a tree grant, so
// the app may create, rename and delete files in its folder), whose provider
// can rename and delete it and names documents by their names (the document
// ID is the folder's part plus the name, as local storage and USB sticks do).
// There, the document under its name has the same ID, and so the same URI,
// before and after the swap: the open tab, the recent files and the folder's
// grant keep pointing at it. Anywhere else (a document picked on its own, a
// provider without rename, a provider whose IDs do not follow the name, as
// cloud providers keep theirs) `plan` says so (Unsupported) and the caller
// replaces the document as before (truncated and copied, with its journal).
//
// Every step is in the journal (ReplaceJournal, mode "swap") before it is
// taken. A kill at any point leaves the document's name holding either the
// old version or the checked new one, except between the two renames, when
// the name is empty for a moment and both versions are whole under their
// temporary names. `recover` (at the next start) looks at what is there and
// finishes the swap or puts the old version back, and asks the user only when
// another app changed the document in between or a step cannot be taken.
//
// Plain JVM code: the provider is behind DocumentStore (SafDocumentStore on
// the tablet, a fake in the unit tests).

import java.io.File
import java.util.UUID

/** A document as its provider describes it. */
data class DocInfo(
  val uri: String,
  val id: String,
  val name: String,
  val size: Long,
  /** Last change in ms since 1970, 0 when the provider gives none. */
  val modified: Long,
  val isDir: Boolean,
  val canWrite: Boolean,
  val canRename: Boolean,
  val canDelete: Boolean,
  /** A folder that takes new files. */
  val canCreate: Boolean,
)

/** The document provider, as the swap needs it. URIs are content URIs as strings. */
interface DocumentStore {
  /** A document URI under a tree grant (opened from a set folder). */
  fun isTreeDocument(uri: String): Boolean
  /** Whether the document is on the tablet's own storage (internal, an SD card, a USB stick), whose folders take a swap. */
  fun onLocalStorage(uri: String): Boolean
  /** Whether the app may write through this URI. */
  fun canWrite(uri: String): Boolean
  fun documentId(uri: String): String
  /** The document, or null when the provider has none at this URI. */
  fun info(uri: String): DocInfo?
  /** The document's folder under the same grant, or null when the provider does not say. */
  fun parent(uri: String): String?
  /** The child of `parent` named exactly `name`, or null. */
  fun child(parent: String, name: String): String?
  /** A new empty document in `parent`: its URI. */
  fun create(parent: String, mime: String, name: String): String
  /** Renames a document: its URI after (the same URI when its ID did not change). */
  fun rename(uri: String, name: String): String
  fun delete(uri: String)
  /** Writes `from` into the (new, empty) document and syncs it. */
  fun write(uri: String, from: File)
  /** Length and CRC-32 of the document, read to its end. */
  fun digest(uri: String): Pair<Long, Long>
}

class AtomicReplace(
  private val store: DocumentStore,
  private val journal: ReplaceJournal,
  /** Called after each step (the unit tests stop the save there). */
  private val after: (Step) -> Unit = {},
) {
  enum class Step { JOURNALED, SIBLING_CREATED, SIBLING_WRITTEN, SIBLING_VERIFIED, ORIGINAL_RENAMED, SIBLING_RENAMED, BACKUP_DELETED }

  /**
   * The swap cannot be used here and nothing was changed: the caller replaces
   * the document the old way.
   */
  class Unsupported(message: String, cause: Throwable? = null) : Exception(message, cause)

  /** The swap stopped after the document was moved aside; the journal finishes it at the next start. */
  class Unfinished(message: String, cause: Throwable? = null) : IllegalStateException(message, cause)

  /** What became of a journal's swap at `recover`. */
  sealed class Outcome {
    /** The document holds the new version; the leftovers are gone. */
    object Finished : Outcome()
    /** The document holds the old version and there is nothing to restore; the leftovers are gone. */
    object RolledBack : Outcome()
    /** Settled (saved, or the old version kept with nothing to restore), but a temporary file stays until the next start. */
    object Leftovers : Outcome()
    /** Not certain: the user is asked (ReplaceJournal.State, as for a replace). Nothing was removed. */
    data class Ask(val state: ReplaceJournal.State, val why: String) : Outcome()
  }

  /** Where and how to swap: the journal entry of the swap, without the save's own fields. */
  data class Plan(
    val uri: String,
    val name: String,
    val parent: String,
    val sibling: String,
    val backup: String,
    val originalSize: Long,
    val originalModified: Long,
  ) {
    fun entry(id: String, original: String, candidate: String, size: Long, crc: Long, at: Long) =
      ReplaceJournal.Entry(id, uri, name, original, candidate, size, crc, at, ReplaceJournal.MODE_SWAP,
        parent, sibling, backup, originalSize, originalModified)
  }

  /**
   * Whether the document at `uri` can be saved by a swap: the plan, or
   * Unsupported (with the reason) when it cannot. Changes nothing.
   */
  fun plan(uri: String, tag: String = UUID.randomUUID().toString().replace("-", "").take(8)): Plan {
    val d = try {
      if (!store.isTreeDocument(uri)) throw Unsupported("the document was opened on its own, not from a folder")
      if (!store.canWrite(uri)) throw Unsupported("no write access to the document")
      store.info(uri) ?: throw Unsupported("the provider does not describe the document")
    } catch (e: Unsupported) {
      throw e
    } catch (e: Exception) {
      throw Unsupported("the document could not be described (${e.message})", e)
    }
    if (d.isDir || !d.canWrite) throw Unsupported("the document cannot be written")
    if (!d.canRename || !d.canDelete) throw Unsupported("the provider cannot rename and delete the document")
    if (!safeName(d.name)) throw Unsupported("the document's name could not be given back exactly after a rename")
    if (!d.id.endsWith(d.name) || d.id.length == d.name.length) throw Unsupported("the provider does not name documents by their names")
    val parent = try {
      store.parent(uri)?.let { p -> store.info(p)?.let { Pair(p, it) } }
    } catch (e: Exception) {
      null
    } ?: throw Unsupported("the document's folder is not known")
    if (!parent.second.isDir || !parent.second.canCreate) throw Unsupported("the folder does not take new files")
    if (!d.id.startsWith(parent.second.id)) throw Unsupported("the provider does not name documents by their folder")
    val base = shortened(d.name)
    return Plan(uri, d.name, parent.first, ".$base.$tag.new", ".$base.$tag.old", d.size, d.modified)
  }

  /**
   * Whether a document opened on its own (the picker, "Open with") would be
   * saved by a swap were it opened from a set folder instead: it is on the
   * tablet's own storage, and it passes the checks `plan` makes of a
   * document. The page then hints, once, at opening the folder as a set
   * folder. False for anything else, and whenever that cannot be told.
   */
  fun folderWouldSwap(uri: String): Boolean = try {
    !store.isTreeDocument(uri) && store.onLocalStorage(uri) && store.canWrite(uri) &&
      (store.info(uri)?.let { d ->
        !d.isDir && d.canWrite && d.canRename && d.canDelete && safeName(d.name) &&
          d.id.endsWith(d.name) && d.id.length > d.name.length
      } ?: false)
  } catch (_: Exception) {
    false
  }

  /**
   * Swaps `candidate` (checked, its length and CRC-32 in `e`) in for the
   * document of the swap entry `e`. Unsupported: nothing changed, the caller
   * replaces the old way. Unfinished: the swap stopped half way; the journal
   * keeps it for `recover`. Any other exception: the document was left as it
   * was.
   */
  fun replace(e: ReplaceJournal.Entry, candidate: File) {
    require(e.swap)
    journal.write(e)
    after(Step.JOURNALED)
    var created: String? = null
    val originalId: String
    val prefix: String
    val sibling: String
    try {
      originalId = store.documentId(e.uri)
      prefix = originalId.removeSuffix(e.name)
      // One left by an earlier try of the same swap (recover).
      store.child(e.parent, e.sibling)?.let { store.delete(it) }
      sibling = store.create(e.parent, TEMP_MIME, e.sibling)
      created = sibling
      after(Step.SIBLING_CREATED)
      if (store.documentId(sibling) != prefix + e.sibling) throw Unsupported("the provider does not name new files by their names")
      val s = store.info(sibling) ?: throw Unsupported("the new file is not there")
      if (!s.canRename || !s.canDelete) throw Unsupported("the provider cannot rename and delete the new file")
      store.write(sibling, candidate)
      after(Step.SIBLING_WRITTEN)
      val got = store.digest(sibling)
      if (got != Pair(e.size, e.crc)) throw Unsupported("the new file read back ${got.first} bytes, not the ${e.size} written")
      after(Step.SIBLING_VERIFIED)
    } catch (x: Exception) {
      // The document is as it was. The new file goes; the journal goes with it
      // (kept when the new file could not be deleted: the next start does).
      val made = created
      val gone = made == null || try { store.delete(made); true } catch (_: Exception) { false }
      if (gone) journal.remove(e.id)
      throw if (x is Unsupported) x else Unsupported("the new version could not be written beside the document (${x.message})", x)
    }
    swap(e, sibling, prefix, originalId)
    journal.remove(e.id)
  }

  // The two renames and the old version's delete. `sibling` holds the checked new version.
  private fun swap(e: ReplaceJournal.Entry, sibling: String, prefix: String, originalId: String) {
    val backup = try {
      store.rename(e.uri, e.backup)
    } catch (x: Exception) {
      // Not moved aside (the name still holds it): as it was.
      if (holds(e.parent, e.name, originalId)) {
        dropSibling(e, sibling)
        throw Unsupported("the document could not be renamed (${x.message})", x)
      }
      throw Unfinished("the save was cut off while the document was renamed (${x.message}); it is finished when the app starts again", x)
    }
    after(Step.ORIGINAL_RENAMED)
    if (store.documentId(backup) != prefix + e.backup) {
      // The provider kept the document's ID on the rename: its URI would now
      // name the old version. Put it back and replace the old way.
      try {
        if (!nameBack(backup, e.name, originalId, e.backup)) throw IllegalStateException("the name came back different")
      } catch (x: Exception) {
        throw Unfinished("the document could not be named back (${x.message}); this is retried when the app starts again", x)
      }
      dropSibling(e, sibling)
      throw Unsupported("the provider keeps a document's ID when it is renamed")
    }
    val named = try {
      nameBack(sibling, e.name, originalId, e.sibling)
    } catch (x: Exception) {
      rollBackOrKeep(e, backup, sibling, originalId, x)
    }
    // The name went to another file in between (the provider gave the new
    // version another name, and it went back to its temporary one): the old
    // version back.
    if (!named) rollBackOrKeep(e, backup, sibling, originalId, IllegalStateException("the document's name was taken by another file while saving"))
    after(Step.SIBLING_RENAMED)
    // The old version goes. Should that fail, the document is saved anyway;
    // the journal stays so the next start deletes it.
    try {
      store.delete(backup)
    } catch (x: Exception) {
      throw Leftover(x)
    }
    after(Step.BACKUP_DELETED)
  }

  /** The document is saved; only the old version could not be deleted (`replace` callers treat it as saved). */
  class Leftover(cause: Throwable) : Exception("the old version stays until the app starts again", cause)

  // The old version back under its name and the new one dropped, then a
  // plain failure; Unfinished when the old version cannot be put back.
  private fun rollBackOrKeep(e: ReplaceJournal.Entry, backup: String, sibling: String, originalId: String, cause: Exception): Nothing {
    val back = try { nameBack(backup, e.name, originalId, e.backup) } catch (_: Exception) { false }
    if (!back) throw Unfinished("the save was cut off (${cause.message}); it is finished when the app starts again", cause)
    dropSibling(e, sibling)
    throw IllegalStateException("${cause.message}; the document was left as it was", cause)
  }

  // Renames `uri` to `name`: true when it then has exactly that name and the
  // ID `id`. A provider that gave it another name (the name was taken) gets
  // it back under `aside`, its temporary name.
  private fun nameBack(uri: String, name: String, id: String, aside: String): Boolean {
    val got = store.rename(uri, name)
    if (store.documentId(got) == id && store.info(got)?.name == name) return true
    try { store.rename(got, aside) } catch (_: Exception) { /* left under the name it got */ }
    return false
  }

  private fun dropSibling(e: ReplaceJournal.Entry, sibling: String) {
    val gone = try { store.delete(sibling); true } catch (_: Exception) { false }
    if (gone) journal.remove(e.id)
  }

  private fun holds(parent: String, name: String, id: String): Boolean = try {
    store.child(parent, name)?.let { store.documentId(it) == id } ?: false
  } catch (_: Exception) {
    false
  }

  /**
   * Settles a swap whose journal is still there (the app was killed, or a
   * step failed), from what the folder holds now. `candidate`: length and
   * CRC-32 of the journal's new file as the app keeps it, or null when it is
   * gone. Finished and RolledBack: the folder holds no leftovers (the caller
   * removes the journal and its kept files). Leftovers: settled, but a
   * temporary file could not be deleted (the journal stays for the next
   * start; nothing to ask). Ask: the journal stays.
   */
  fun recover(e: ReplaceJournal.Entry, candidate: Pair<Long, Long>?): Outcome {
    require(e.swap)
    val have = candidate == Pair(e.size, e.crc)
    val keep = if (have) ReplaceJournal.State.INTERRUPTED else ReplaceJournal.State.UNRESTORABLE
    var o: DocInfo?
    var b: DocInfo?
    val s: DocInfo?
    val originalId: String
    try {
      originalId = store.documentId(e.uri)
      o = store.child(e.parent, e.name)?.let { store.info(it) }
      s = store.child(e.parent, e.sibling)?.let { store.info(it) }
      b = store.child(e.parent, e.backup)?.let { store.info(it) }
    } catch (x: Exception) {
      return Outcome.Ask(if (have) ReplaceJournal.State.INACCESSIBLE else ReplaceJournal.State.UNRESTORABLE, "the folder could not be read (${x.message})")
    }
    try {
      // The name holds the new version: the swap went through.
      if (o != null && isNew(o, e)) return settled(Outcome.Finished, s, b)
      if (o == null && b != null) {
        // The old version is aside and the name is empty.
        if (b.id == originalId) {
          // The provider kept the ID on the rename (cut off before that was
          // seen): the old version back, and the user asked as for a replace.
          if (!nameBack(b.uri, e.name, originalId, e.backup)) return Outcome.Ask(keep, "the document could not be named back")
          if (!have) return Outcome.Ask(keep, "the provider cannot swap a save in")
          settled(Outcome.RolledBack, s)
          return Outcome.Ask(ReplaceJournal.State.INTERRUPTED, "the provider cannot swap a save in")
        }
        if (s != null && isNew(s, e)) {
          if (!nameBack(s.uri, e.name, originalId, e.sibling)) return Outcome.Ask(keep, "the document's name could not be given to the new version")
          return settled(Outcome.Finished, b)
        }
        // No whole new version beside it: the old version back under its name.
        if (!nameBack(b.uri, e.name, originalId, e.backup)) return Outcome.Ask(keep, "the document could not be named back")
        b = null
        o = store.child(e.parent, e.name)?.let { store.info(it) } ?: return Outcome.Ask(keep, "the document is not there after it was named back")
      }
      if (o == null) {
        // Neither the document nor the old version aside: moved or deleted by
        // someone else. The new version is offered as an export.
        if (have) settled(Outcome.RolledBack, s)
        return Outcome.Ask(if (have) ReplaceJournal.State.INACCESSIBLE else ReplaceJournal.State.UNRESTORABLE, "the document is no longer in its folder")
      }
      // The name holds a version that is not the new one.
      if (b != null) return Outcome.Ask(keep, "another file took the document's name while it was saved")
      val unchanged = o.size == e.originalSize && (e.originalModified <= 0 || o.modified <= 0 || o.modified == e.originalModified)
      if (!unchanged) {
        if (have) settled(Outcome.RolledBack, s)
        return Outcome.Ask(keep, "the document was changed by another app while it was saved")
      }
      // The old version, untouched. A whole new version beside it is swapped
      // in; else the cached new file is written again; else the save is let go.
      val sibling = s?.takeIf { isNew(it, e) }
      if (sibling == null && !have) return settled(Outcome.RolledBack, s)
      if (e.attempts >= MAX_ATTEMPTS) return Outcome.Ask(keep, "finishing the save failed ${e.attempts} times")
      val again = e.copy(attempts = e.attempts + 1)
      journal.write(again)
      return try {
        if (sibling != null) {
          swap(again, sibling.uri, originalId.removeSuffix(e.name), originalId)
          journal.remove(e.id)
        } else {
          replace(again, File(e.candidate))
        }
        Outcome.Finished
      } catch (_: Leftover) {
        Outcome.Leftovers
      } catch (x: Exception) {
        // Asked about: the journal stays (a failed step may have removed it).
        if (journal.find(e.id) == null) journal.write(again)
        Outcome.Ask(keep, x.message ?: "the save could not be finished")
      }
    } catch (x: Exception) {
      return Outcome.Ask(keep, "the save could not be finished (${x.message})")
    }
  }

  // `outcome` when the leftovers could be deleted, else Leftovers.
  private fun settled(outcome: Outcome, vararg leftovers: DocInfo?): Outcome {
    var all = true
    for (d in leftovers) {
      if (d == null) continue
      try { store.delete(d.uri) } catch (_: Exception) { all = false }
    }
    return if (all) outcome else Outcome.Leftovers
  }

  private fun isNew(d: DocInfo, e: ReplaceJournal.Entry): Boolean =
    (d.size < 0 || d.size == e.size) && store.digest(d.uri) == Pair(e.size, e.crc)

  /**
   * After a restore of a swap's journal (the new version written in again,
   * by a swap of its own or the old way): its leftovers in the folder go.
   */
  fun dropLeftovers(e: ReplaceJournal.Entry) {
    if (!e.swap) return
    for (name in listOf(e.sibling, e.backup)) {
      try { store.child(e.parent, name)?.let { store.delete(it) } } catch (_: Exception) { /* left for the user */ }
    }
  }

  companion object {
    /** The new version's type while it has its temporary name (a provider keeps the name as given). */
    const val TEMP_MIME = "application/octet-stream"

    /** Tries at finishing a swap at start before the user is asked. */
    const val MAX_ATTEMPTS = 2

    /**
     * A name a provider gives back exactly after renames (the FAT rules
     * local storage applies to every rename): no reserved characters, no
     * trailing dot or space, at most 255 bytes.
     */
    fun safeName(name: String): Boolean =
      name.isNotEmpty() && name != "." && name != ".." &&
        name.none { it < ' ' || it == '\u007f' || it in "\"*/:<>?\\|" } &&
        !name.endsWith('.') && !name.endsWith(' ') &&
        name.toByteArray(Charsets.UTF_8).size <= 255

    /** The document's name cut to fit in a temporary name (at most 200 bytes). */
    fun shortened(name: String): String {
      val sb = StringBuilder()
      var bytes = 0
      var i = 0
      while (i < name.length) {
        val cp = name.codePointAt(i)
        val n = String(Character.toChars(cp)).toByteArray(Charsets.UTF_8).size
        if (bytes + n > 200) break
        sb.appendCodePoint(cp)
        bytes += n
        i += Character.charCount(cp)
      }
      return sb.toString()
    }
  }
}

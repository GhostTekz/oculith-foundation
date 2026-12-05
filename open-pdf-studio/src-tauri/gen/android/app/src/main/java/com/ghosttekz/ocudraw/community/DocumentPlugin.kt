package com.ghosttekz.ocudraw.community

// Documents through the Storage Access Framework, for src-tauri/src/mobile_document.rs:
// the system picker (open and create), the display name and write access of
// a content URI, whether a document is still there, and reading or
// replacing a document's bytes.
//
// Bytes cross the bridge in chunks (CHUNK_BYTES): a whole drawing as one
// base64 string was parsed on the main thread and held several times over,
// which runs a large sheet set out of memory. A read stages the document in
// the app cache first (a provider's stream may not seek), then hands it out
// chunk by chunk; a write collects the chunks in a staged file and replaces
// the document only once all of it is there.
//
// A save by range (appendBegin, appendCommit) appends an incremental update
// to the staged copy a read made: the copy and the appended bytes go into a
// new file, which is checked (IncrementCheck, and that it opens with the same
// page count) before it replaces the document; the document is then read back
// and compared. Until that holds, the staged original is kept, and a journal
// in the save staging folder keeps both files across a restart.

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.Logger
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.util.UUID
import java.util.zip.CRC32
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

@InvokeArg
class NoticeArgs {
  lateinit var path: String
}

@InvokeArg
class DocumentUriArgs {
  lateinit var uri: String
}

@InvokeArg
class DocumentNameArgs {
  var name: String? = null
  var mime: String? = null
}

@InvokeArg
class DocumentWriteArgs {
  lateinit var uri: String
  lateinit var data: String
}

@InvokeArg
class DocumentChunkArgs {
  lateinit var token: String
  var offset: Long = 0
  var length: Int = 0
}

@InvokeArg
class DocumentAppendArgs {
  lateinit var token: String
  lateinit var data: String
}

@InvokeArg
class DocumentAppendBeginArgs {
  lateinit var uri: String
  lateinit var token: String
}

@InvokeArg
class DocumentAppendCommitArgs {
  lateinit var token: String
  var size: Long = -1
  var base: Long = -1
  var startxref: Long = -1
  var pages: Int = -1
  var objects: Int = -1
  var freed: Int = -1
}

@InvokeArg
class DocumentPendingArgs {
  var uri: String? = null
}

@InvokeArg
class DocumentJournalArgs {
  lateinit var id: String
  var title: String? = null
}

@InvokeArg
class DocumentTokenArgs {
  lateinit var token: String
}

@InvokeArg
class DocumentCommitArgs {
  lateinit var token: String
  var size: Long = -1
}

/** The largest chunk handed out or taken in one call (bytes, before base64). */
const val CHUNK_BYTES = 2 * 1024 * 1024

@TauriPlugin
class DocumentPlugin(private val activity: Activity) : Plugin(activity) {
  // Reads and writes run off the UI thread, one at a time.
  private val io = Executors.newSingleThreadExecutor()

  private val grantFlags =
    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

  /**
   * A license text the APK ships (assets/notices/, the Tauri resources) for
   * About ▸ Notices: the WebView's file APIs cannot open APK assets. Only
   * paths under notices/, read off the UI thread, at most 4 MB.
   */
  /**
   * Whether the app was restarted because its page's process died
   * (MainActivity.restartAfterRendererGone sets it); read once. The page then
   * opens the drawings of the session again, on their pages.
   */
  @Command
  fun takeRendererGone(invoke: Invoke) {
    val prefs = activity.getSharedPreferences(MainActivity.SHELL_PREFS, android.content.Context.MODE_PRIVATE)
    val at = prefs.getLong(MainActivity.RENDERER_GONE_AT, 0L)
    if (at != 0L) prefs.edit().remove(MainActivity.RENDERER_GONE_AT).commit()
    val res = JSObject()
    // Only a recent one counts (the restart follows within seconds).
    res.put("gone", at != 0L && System.currentTimeMillis() - at < 5 * 60_000L)
    invoke.resolve(res)
  }

  @Command
  fun readNotice(invoke: Invoke) {
    val args = invoke.parseArgs(NoticeArgs::class.java)
    val path = args.path
    if (!path.startsWith("notices/") || path.contains("..")) {
      invoke.reject("not a notice")
      return
    }
    io.execute {
      try {
        val bytes = activity.assets.open(path).use { input ->
          val out = java.io.ByteArrayOutputStream()
          val buf = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            if (out.size() > 4 * 1024 * 1024) throw IllegalStateException("notice too large")
          }
          out.toByteArray()
        }
        invoke.resolve(JSObject().put("text", String(bytes, Charsets.UTF_8)))
      } catch (e: Exception) {
        invoke.reject("$path: ${e.message}")
      }
    }
  }

  @Command
  fun pick(invoke: Invoke) {
    lastPick = null
    android.util.Log.i("OcuDocument", "pick: the picker opens")
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "application/pdf"
      addFlags(grantFlags or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    }
    startActivityForResult(invoke, intent, "pickResult")
  }

  @Command
  fun create(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentNameArgs::class.java)
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      // The file's own media type (an export may be a CSV, an image, ...).
      type = args.mime ?: "application/pdf"
      putExtra(Intent.EXTRA_TITLE, args.name ?: "document.pdf")
      addFlags(grantFlags or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    }
    startActivityForResult(invoke, intent, "pickResult")
  }

  // The picker's answer, kept until the page asks for it (lastPicked): on a
  // slow device the answer to the pick call itself was sometimes lost on
  // its way back to the page after the picker closed, and the drawing the
  // user picked never opened.
  @Volatile private var lastPick: JSObject? = null
  @Volatile private var lastPickId = 0

  @ActivityCallback
  fun pickResult(invoke: Invoke, result: ActivityResult) {
    val res = JSObject()
    val uri = result.data?.data
    // Kept in release builds too (Logger is debug-only): a lost pick shows
    // here whether the picker's answer reached the plugin at all.
    android.util.Log.i("OcuDocument", "pick: result ${result.resultCode}, ${if (uri != null) "a document" else "no document"}")
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      res.put("document", null)
    } else {
      keepGrant(uri, result.data?.flags ?: 0)
      res.put("document", describe(uri))
    }
    lastPickId += 1
    res.put("pickId", lastPickId)
    lastPick = res
    invoke.resolve(res)
    android.util.Log.i("OcuDocument", "pick: answered the page (pick ${lastPickId})")
  }

  // The last picker answer, once (then forgotten); {pending: true} while the
  // picker is still open or its answer was already taken.
  @Command
  fun lastPicked(invoke: Invoke) {
    val res = lastPick
    lastPick = null
    android.util.Log.i("OcuDocument", "lastPicked: ${if (res == null) "nothing kept" else "the kept answer"}")
    if (res == null) {
      invoke.resolve(JSObject().apply { put("pending", true) })
    } else {
      invoke.resolve(res)
    }
  }

  @Command
  fun info(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      try {
        val uri = Uri.parse(args.uri)
        keepGrant(uri, grantFlags)
        invoke.resolve(describe(uri))
      } catch (e: Exception) {
        invoke.reject(e.message ?: "no details for this document")
      }
    }
  }

  // Whether the document is still there, for crash recovery: it must not
  // drop the unsaved markups of a drawing that only looks gone. A document
  // the provider no longer has is gone (false); a check that cannot be made
  // (no grant any more, a provider that does not answer) is an error, and
  // the caller keeps what it has.
  @Command
  fun exists(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      val res = JSObject()
      try {
        val uri = Uri.parse(args.uri)
        val pfd = activity.contentResolver.openFileDescriptor(uri, "r")
        pfd?.close()
        res.put("exists", pfd != null)
        invoke.resolve(res)
      } catch (e: FileNotFoundException) {
        res.put("exists", false)
        invoke.resolve(res)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the document could not be checked")
      }
    }
  }

  // A document another app handed over ("Open with", share). With a grant
  // that lasts, it is used where it is. Without one (a mail attachment, a
  // chat file) the sending app can take access back at any time, and the
  // drawing could then no longer be saved or recovered: the app keeps its
  // own copy (files/opened/), reached through its own FileProvider.
  @Command
  fun adopt(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      try {
        val uri = Uri.parse(args.uri)
        keepGrant(uri, grantFlags)
        val lasting = activity.contentResolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }
        val res = JSObject()
        if (lasting) {
          res.put("uri", uri.toString())
          res.put("name", displayName(uri))
          res.put("copied", false)
          invoke.resolve(res)
          return@execute
        }
        val name = (displayName(uri) ?: "document.pdf").replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").take(120)
        val dir = File(File(activity.filesDir, "opened"), UUID.randomUUID().toString()).apply { mkdirs() }
        val copy = File(dir, if (name.isBlank()) "document.pdf" else name)
        activity.contentResolver.openInputStream(uri)?.use { input ->
          FileOutputStream(copy).use { out -> input.copyTo(out, 256 * 1024) }
        } ?: throw IllegalStateException("the document could not be opened")
        val kept = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", copy)
        res.put("uri", kept.toString())
        res.put("name", copy.name)
        res.put("copied", true)
        invoke.resolve(res)
      } catch (e: SecurityException) {
        // The sending app did not share read access (its grant was not
        // given or not honoured): told as such, not as a failed read.
        invoke.reject("no-read-access: the app that sent this document did not share read access (${e.message})")
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the document could not be kept")
      }
    }
  }

  // ── Reading in chunks ─────────────────────────────────────────────────────
  private val reads = ConcurrentHashMap<String, File>()
  private val writes = ConcurrentHashMap<String, Pair<String, File>>()
  // A save by range under way: its write token -> the staged read it appends
  // to, and the CRC-32 of the new file so far (taken as it is written, so the
  // check after the replace need not read the new file again).
  private val appends = ConcurrentHashMap<String, File>()
  private val appendCrcs = ConcurrentHashMap<String, CRC32>()

  private fun stagingDir(name: String) = File(activity.cacheDir, name).apply { mkdirs() }

  // Replaces by a save by range that may not have finished (ReplaceJournal),
  // with the two versions each names, in the no-backup files: the system does
  // not clear that folder when storage runs low, as it may the cache.
  private val journal by lazy { ReplaceJournal(File(activity.noBackupFilesDir, ReplaceJournal.KEEP_FOLDER)) }
  // Where journals were kept before (the cache): moved over at start.
  private val cacheJournal by lazy { ReplaceJournal(File(activity.cacheDir, "save-staging")) }

  // A staged read now lives as long as its document is open (the page reads
  // it by range): copies left by an earlier run go at start, except the two
  // files a save by range that did not finish names in its journal (the
  // original and the checked new version).
  override fun load(webView: android.webkit.WebView) {
    super.load(webView)
    io.execute {
      try {
        val moved = journal.adoptFrom(cacheJournal)
        if (moved > 0) android.util.Log.w("OcuDocument", "moved $moved interrupted-save journal(s) out of the cache")
        val gone = journal.removeOrphans(System.currentTimeMillis())
        if (gone.isNotEmpty()) android.util.Log.i("OcuDocument", "removed ${gone.size} kept file(s) no journal names")
      } catch (e: Exception) {
        android.util.Log.w("OcuDocument", "the interrupted-save journal could not be tidied: ${e.message}")
      }
      val kept = journal.keptPaths()
      if (kept.isNotEmpty()) android.util.Log.w("OcuDocument", "a save by range did not finish; kept ${kept.size} files for it")
      // A journal that cannot be read keeps every staged file.
      if (kept.isEmpty() && journal.anyFiles()) return@execute
      File(activity.cacheDir, "read-staging").listFiles()?.forEach { if (it.path !in kept) it.delete() }
    }
  }

  @Command
  fun readBegin(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      var staged: File? = null
      val uri = Uri.parse(args.uri)
      val setBytes = documentSize(uri)
      try {
        // The set is copied here first: refused before anything is written
        // when there is no room for it, saying how much is needed.
        val free = stagingDir("read-staging").usableSpace
        if (setBytes > 0 && !SpaceCheck.enoughToOpen(free, setBytes)) throw IllegalStateException(SpaceCheck.openRefusal(free, setBytes))
        staged = File.createTempFile("read-", ".pdf", stagingDir("read-staging"))
        activity.contentResolver.openInputStream(uri)?.use { input ->
          FileOutputStream(staged).use { out -> input.copyTo(out, 256 * 1024) }
        } ?: throw IllegalStateException("the document could not be opened")
        val token = UUID.randomUUID().toString()
        reads[token] = staged
        val res = JSObject()
        res.put("token", token)
        res.put("size", staged.length())
        res.put("chunk", CHUNK_BYTES)
        // The page reads it straight from the file (mobile_document.rs, ocudoc://).
        res.put("file", staged.name)
        invoke.resolve(res)
      } catch (e: Exception) {
        staged?.delete()
        // Ran out of room while copying (a provider without a size): the
        // same plain refusal, with the room left after the partial copy went.
        val message = if (SpaceCheck.isNoSpace(e)) SpaceCheck.openRefusal(stagingDir("read-staging").usableSpace, setBytes) else e.message
        invoke.reject(message ?: "the document could not be read")
      }
    }
  }

  @Command
  fun readChunk(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentChunkArgs::class.java)
    io.execute {
      try {
        val file = reads[args.token] ?: throw IllegalStateException("no read under way")
        val length = args.length.coerceIn(0, CHUNK_BYTES)
        val buf = ByteArray(length)
        var got = 0
        RandomAccessFile(file, "r").use { raf ->
          raf.seek(args.offset)
          while (got < length) {
            val n = raf.read(buf, got, length - got)
            if (n < 0) break
            got += n
          }
        }
        val res = JSObject()
        res.put("data", Base64.encodeToString(buf, 0, got, Base64.NO_WRAP))
        invoke.resolve(res)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the document could not be read")
      }
    }
  }

  @Command
  fun readEnd(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentTokenArgs::class.java)
    io.execute {
      reads.remove(args.token)?.delete()
      invoke.resolve(JSObject())
    }
  }

  // ── Writing in chunks ─────────────────────────────────────────────────────
  @Command
  fun writeBegin(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      try {
        val staged = File.createTempFile("save-", ".pdf", stagingDir("save-staging"))
        val token = UUID.randomUUID().toString()
        writes[token] = Pair(args.uri, staged)
        val res = JSObject()
        res.put("token", token)
        res.put("chunk", CHUNK_BYTES)
        invoke.resolve(res)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the document could not be written")
      }
    }
  }

  @Command
  fun writeChunk(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentAppendArgs::class.java)
    io.execute {
      try {
        val (_, staged) = writes[args.token] ?: throw IllegalStateException("no write under way")
        val bytes = Base64.decode(args.data, Base64.DEFAULT)
        FileOutputStream(staged, true).use { it.write(bytes) }
        appendCrcs[args.token]?.update(bytes)
        invoke.resolve(JSObject())
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the document could not be written")
      }
    }
  }

  @Command
  fun writeAbort(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentTokenArgs::class.java)
    io.execute {
      appends.remove(args.token)
      appendCrcs.remove(args.token)
      writes.remove(args.token)?.second?.delete()
      invoke.resolve(JSObject())
    }
  }

  // Replace the document with the staged bytes (the same checks as write).
  @Command
  fun writeCommit(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentCommitArgs::class.java)
    io.execute {
      val entry = writes.remove(args.token)
      if (entry == null) {
        invoke.reject("no write under way")
        return@execute
      }
      // A save by range ends with its own checks (appendCommit), never here.
      if (appends.remove(args.token) != null) {
        appendCrcs.remove(args.token)
        entry.second.delete()
        invoke.reject("a save by range is committed with appendCommit")
        return@execute
      }
      val (target, staged) = entry
      try {
        if (args.size >= 0 && staged.length() != args.size) {
          throw IllegalStateException("${staged.length()} of ${args.size} bytes arrived; the document was left as it was")
        }
        FileOutputStream(staged, true).use { it.fd.sync() }
        replaceDocument(Uri.parse(target), staged)
        staged.delete()
        invoke.resolve(JSObject())
      } catch (e: SecurityException) {
        staged.delete()
        invoke.reject("this document is read-only here: use Save As (${e.message})")
      } catch (e: Exception) {
        Logger.error("document write failed: ${e.message}")
        invoke.reject(e.message ?: "the document could not be written")
      }
    }
  }

  // ── Saving by range ───────────────────────────────────────────────────────
  // The staged read `token` (readBegin) is copied into a new staged read
  // file; the page then sends the appended bytes with writeChunk and ends
  // with appendCommit (or writeAbort).
  @Command
  fun appendBegin(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentAppendBeginArgs::class.java)
    io.execute {
      var out: File? = null
      try {
        val source = reads[args.token] ?: throw IllegalStateException("the document is not staged")
        // Room for the new copy and the document's new version, checked
        // before anything is written.
        val free = stagingDir("read-staging").usableSpace
        if (!SpaceCheck.enough(free, source.length())) throw IllegalStateException(SpaceCheck.refusal(free, source.length()))
        out = File.createTempFile("read-", ".pdf", stagingDir("read-staging"))
        val crc = CRC32()
        source.inputStream().use { input ->
          FileOutputStream(out).use { output ->
            val buf = ByteArray(256 * 1024)
            while (true) {
              val n = input.read(buf)
              if (n < 0) break
              output.write(buf, 0, n)
              crc.update(buf, 0, n)
            }
          }
        }
        if (out.length() != source.length()) throw IllegalStateException("the staged document could not be copied")
        val token = UUID.randomUUID().toString()
        writes[token] = Pair(args.uri, out)
        appends[token] = source
        appendCrcs[token] = crc
        val res = JSObject()
        res.put("token", token)
        res.put("chunk", CHUNK_BYTES)
        res.put("base", source.length())
        invoke.resolve(res)
      } catch (e: Exception) {
        out?.delete()
        invoke.reject(e.message ?: "the document could not be saved")
      }
    }
  }

  // Check the new file, replace the document with it, check what the document
  // then holds, and hand the new file back as a staged read (its token, name
  // and size) for the page to read from. A check that fails leaves the
  // document as it was.
  @Command
  fun appendCommit(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentAppendCommitArgs::class.java)
    io.execute {
      val entry = writes.remove(args.token)
      val source = appends.remove(args.token)
      val crc = appendCrcs.remove(args.token)
      if (entry == null || source == null || crc == null) {
        entry?.second?.delete()
        invoke.reject("no save under way")
        return@execute
      }
      val (target, out) = entry
      var record: ReplaceJournal.Entry? = null
      // The versions kept for the journal (ReplaceJournal.keep), and how they
      // go back to the cache: after a verified replace, or a refusal before it.
      val kept = mutableListOf<ReplaceJournal.Kept>()
      val repoint = { from: File, to: File -> for ((k, v) in reads) if (v.path == from.path) reads[k] = to }
      val putBack = {
        for (k in kept) {
          val back = journal.release(k, stagingDir("read-staging"))
          if (back != null) repoint(k.file, back)
        }
        kept.clear()
      }
      try {
        if (args.size < 0 || out.length() != args.size) {
          throw IllegalStateException("${out.length()} of ${args.size} bytes arrived; the document was left as it was")
        }
        if (args.base != source.length()) throw IllegalStateException("the save started from another version; the document was left as it was")
        FileOutputStream(out, true).use { it.fd.sync() }
        try {
          IncrementCheck.check(out, args.base, args.startxref, args.objects, args.freed)
        } catch (e: IncrementCheck.Failed) {
          throw IllegalStateException("the saved file did not check out (${e.message}); the document was left as it was")
        }
        checkPages(out, source, args.pages)
        val uri = Uri.parse(target)
        val now = activity.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1L
        // A replace of this document that did not finish changed its size
        // itself: its journal says so, and this save may complete it.
        val earlier = journal.forUri(target)
        if (now >= 0 && now != source.length() && earlier.isEmpty()) {
          throw IllegalStateException("the document was changed by another app since it was opened; it was left as it was")
        }
        // Both versions kept where the system does not clear them, and the
        // journal synced, before the first byte of the replace. Without them
        // there is no safe way back: the document is left as it was. A moved
        // file stays a read under its new path (the page finds it by name).
        try {
          kept += journal.keep(source).also { if (it.moved) repoint(source, it.file) }
          kept += journal.keep(out).also { if (it.moved) repoint(out, it.file) }
        } catch (e: Exception) {
          putBack()
          throw IllegalStateException("no safe copy of the save could be kept (${e.message}); the document was left as it was")
        }
        val newFile = kept[1].file
        val written = ReplaceJournal.Entry(UUID.randomUUID().toString(), target, displayName(uri) ?: "document.pdf",
          kept[0].file.path, newFile.path, out.length().takeIf { it > 0 } ?: newFile.length(), crc.value, System.currentTimeMillis())
        try {
          journal.write(written)
        } catch (e: Exception) {
          putBack()
          throw IllegalStateException("the save journal could not be written (${e.message}); the document was left as it was")
        }
        record = written
        replaceDocumentVerified(uri, newFile, Pair(written.size, written.crc))
        // The document verifies: the journal goes, and both versions go back
        // to the cache (the new one is the document's read from now on).
        journal.remove(written.id)
        val newBack = journal.release(kept[1], stagingDir("read-staging"))
        val originalBack = journal.release(kept[0], stagingDir("read-staging"))
        if (originalBack != null) repoint(kept[0].file, originalBack)
        val current = newBack ?: out
        // The document holds a checked save now: an earlier unfinished one's
        // journal and files go (not a file a read still uses).
        for (e in earlier) settle(e, keep = current.path)
        val token = UUID.randomUUID().toString()
        reads[token] = current
        val res = JSObject()
        res.put("token", token)
        res.put("file", current.name)
        res.put("size", current.length())
        invoke.resolve(res)
      } catch (e: SecurityException) {
        // Refused before anything was written: nothing to keep.
        record?.let { journal.remove(it.id) }
        putBack()
        out.delete()
        invoke.reject("this document is read-only here (${e.message})")
      } catch (e: Exception) {
        Logger.error("save by range failed: ${e.message}")
        // Before the journal the document is untouched: the new file goes.
        // After it, both files stay (the journal keeps them at the next start).
        if (record == null) out.delete()
        invoke.reject(e.message ?: "the document could not be saved")
      }
    }
  }

  // A journal whose document verified: it goes, and so do its files, except
  // `keep` and any file a read still uses.
  private fun settle(e: ReplaceJournal.Entry, keep: String? = null) {
    journal.remove(e.id)
    for (path in listOf(e.candidate, e.original)) {
      if (path.isEmpty() || path == keep || reads.values.any { it.path == path }) continue
      File(path).delete()
    }
  }

  // ── Interrupted saves ─────────────────────────────────────────────────────
  // The replaces whose journal is still there (all, or those of `uri`), each
  // as ReplaceJournal.State says: a finished one is settled here and not
  // listed; the others come back as { id, uri, name, size, state }
  // (interrupted, inaccessible or unrestorable) for the page to ask about.
  @Command
  fun pendingSaves(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentPendingArgs::class.java)
    io.execute {
      try {
        val list = JSArray()
        for (e in args.uri?.let { journal.forUri(it) } ?: journal.entries()) {
          val state = stateOf(e)
          if (state == ReplaceJournal.State.DONE) {
            settle(e)
            continue
          }
          list.put(JSObject().apply {
            put("id", e.id)
            put("uri", e.uri)
            put("name", e.name)
            put("size", e.size)
            put("state", state.name.lowercase())
            // Whether any version is still kept to export (an unrestorable
            // save may still have the version before it).
            put("kept", File(e.candidate).isFile || File(e.original).isFile)
          })
        }
        invoke.resolve(JSObject().apply { put("pending", list) })
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the interrupted saves could not be checked")
      }
    }
  }

  private fun stateOf(e: ReplaceJournal.Entry): ReplaceJournal.State {
    val file = File(e.candidate)
    val candidate = when {
      !file.isFile -> null
      file.length() != e.size -> Pair(file.length(), -1L)
      else -> ReplaceJournal.digest(file.inputStream())
    }
    val uri = Uri.parse(e.uri)
    return ReplaceJournal.state(e, candidate,
      { activity.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } },
      { activity.contentResolver.openInputStream(uri)?.let { ReplaceJournal.digest(it) } })
  }

  // Restore: write the journal's checked new file into the document again,
  // read it back, and only then let the journal and its files go.
  @Command
  fun restoreSaved(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentJournalArgs::class.java)
    io.execute {
      try {
        val e = journal.find(args.id) ?: throw IllegalStateException("this interrupted save is no longer kept")
        val file = File(e.candidate)
        if (!file.isFile || ReplaceJournal.digest(file.inputStream()) != Pair(e.size, e.crc)) {
          throw IllegalStateException("the saved version is no longer intact; nothing was changed")
        }
        replaceDocumentVerified(Uri.parse(e.uri), file, Pair(e.size, e.crc))
        settle(e)
        invoke.resolve(JSObject().apply { put("restored", true) })
      } catch (e: SecurityException) {
        invoke.reject("this document is read-only here (${e.message}); the saved version is kept")
      } catch (e: Exception) {
        Logger.error("restore of an interrupted save failed: ${e.message}")
        invoke.reject(e.message ?: "the saved version could not be restored; it is kept")
      }
    }
  }

  // The journal's new file through the share sheet (Keep as is, or a
  // document that cannot be opened any more), under the document's name. A
  // hard link in the share folder gives it that name without a copy; the
  // file itself is shared where no link can be made (Android lets an app
  // make none), from the journal's folder, which res/xml/file_paths.xml
  // names for the FileProvider. The journal stays.
  @Command
  fun exportSaved(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentJournalArgs::class.java)
    io.execute {
      try {
        val e = journal.find(args.id) ?: throw IllegalStateException("this interrupted save is no longer kept")
        // The new version when it is there and whole, else the version before
        // the save (an unrestorable save still has that to give).
        val candidate = File(e.candidate)
        val file = if (candidate.isFile && candidate.length() == e.size) candidate
          else File(e.original).takeIf { it.isFile } ?: throw IllegalStateException("no version of this save is kept any more")
        val name = e.name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").take(120).ifBlank { "document.pdf" }
        val dir = File(File(activity.cacheDir, "share"), UUID.randomUUID().toString()).apply { mkdirs() }
        val link = File(dir, name)
        val shared = try {
          java.nio.file.Files.createLink(link.toPath(), file.toPath())
          link
        } catch (_: Exception) {
          dir.delete()
          file
        }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", shared)
        val send = Intent(Intent.ACTION_SEND).apply {
          type = "application/pdf"
          putExtra(Intent.EXTRA_STREAM, uri)
          clipData = ClipData.newUri(activity.contentResolver, name, uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(send, args.title?.take(120)).apply {
          clipData = send.clipData
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.runOnUiThread {
          try {
            activity.startActivity(chooser)
            invoke.resolve(JSObject().apply { put("shared", true) })
          } catch (_: ActivityNotFoundException) {
            invoke.reject("no app on this tablet can receive this file")
          } catch (ex: Exception) {
            invoke.reject(ex.message ?: "the share sheet could not be opened")
          }
        }
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the saved version could not be shared")
      }
    }
  }

  // The new file opens with the page count the page saved. A file the
  // platform renderer does not open at all is only refused when it opened
  // the original.
  private fun checkPages(out: File, source: File, pages: Int) {
    fun count(f: File): Int? {
      val pfd = try {
        android.os.ParcelFileDescriptor.open(f, android.os.ParcelFileDescriptor.MODE_READ_ONLY)
      } catch (_: Exception) {
        return null
      }
      // The renderer owns the descriptor and closes it with itself.
      return try {
        android.graphics.pdf.PdfRenderer(pfd).use { it.pageCount }
      } catch (_: Exception) {
        try { pfd.close() } catch (_: Exception) { /* closed */ }
        null
      }
    }
    val got = count(out)
    if (got == null) {
      if (count(source) != null) throw IllegalStateException("the saved file does not open; the document was left as it was")
      return
    }
    if (pages >= 0 && got != pages) throw IllegalStateException("the saved file has $got pages, not $pages; the document was left as it was")
  }

  // replaceDocument, then the document read back and compared with the file
  // it was replaced with (length and CRC-32, taken as that file was written).
  private fun replaceDocumentVerified(uri: Uri, staged: File, expected: Pair<Long, Long>) {
    replaceDocument(uri, staged)
    val stream = activity.contentResolver.openInputStream(uri)
      ?: throw IllegalStateException("the document could not be read back; the saved version is kept at ${staged.path}")
    val got = crcOf(stream)
    if (got != expected) {
      throw IllegalStateException("the document does not hold what was written; the saved version is kept at ${staged.path}")
    }
  }

  private fun crcOf(input: java.io.InputStream): Pair<Long, Long> = input.use { s ->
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

  // Truncate the document ("wt") and copy the staged file in; the length is
  // checked after. A failed copy leaves the staged file and names it.
  private fun replaceDocument(uri: Uri, staged: File) {
    val pfd = activity.contentResolver.openFileDescriptor(uri, "wt")
      ?: throw IllegalStateException("the document cannot be written")
    pfd.use { descriptor ->
      FileOutputStream(descriptor.fileDescriptor).use { out ->
        staged.inputStream().use { it.copyTo(out, 256 * 1024) }
        out.flush()
        try { out.fd.sync() } catch (_: Exception) { /* a pipe from a cloud provider */ }
      }
    }
    val written = activity.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1L
    if (written >= 0 && written != staged.length()) {
      throw IllegalStateException("the document holds $written bytes after the write, not ${staged.length()}; a copy is at ${staged.path}")
    }
  }

  @Command
  fun read(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      try {
        val bytes = activity.contentResolver.openInputStream(Uri.parse(args.uri))?.use { it.readBytes() }
          ?: throw IllegalStateException("the document could not be opened")
        val res = JSObject()
        res.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
        invoke.resolve(res)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the document could not be read")
      }
    }
  }

  // Replace the document. All bytes are decoded and staged in the app cache
  // before the document is truncated ("wt"); the length is checked after.
  // A failed write leaves the staged copy in the cache and names it.
  @Command
  fun write(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentWriteArgs::class.java)
    io.execute {
      var staged: File? = null
      try {
        val bytes = Base64.decode(args.data, Base64.DEFAULT)
        val dir = File(activity.cacheDir, "save-staging").apply { mkdirs() }
        staged = File.createTempFile("save-", ".pdf", dir)
        FileOutputStream(staged).use { out ->
          out.write(bytes)
          out.fd.sync()
        }
        val uri = Uri.parse(args.uri)
        val pfd = activity.contentResolver.openFileDescriptor(uri, "wt")
          ?: throw IllegalStateException("the document cannot be written")
        pfd.use { descriptor ->
          FileOutputStream(descriptor.fileDescriptor).use { out ->
            staged.inputStream().use { it.copyTo(out) }
            out.flush()
            try { out.fd.sync() } catch (_: Exception) { /* a pipe from a cloud provider */ }
          }
        }
        val written = activity.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1L
        if (written >= 0 && written != bytes.size.toLong()) {
          throw IllegalStateException("the document holds $written bytes after the write, not ${bytes.size}; a copy is at ${staged.path}")
        }
        staged.delete()
        invoke.resolve(JSObject())
      } catch (e: SecurityException) {
        staged?.delete()
        invoke.reject("this document is read-only here: use Save As (${e.message})")
      } catch (e: Exception) {
        Logger.error("document write failed: ${e.message}")
        invoke.reject(e.message ?: "the document could not be written")
      }
    }
  }

  // A grant that lasts across restarts, where the provider offers one
  // (picker results do; a share or "Open with" usually does not).
  private fun keepGrant(uri: Uri, flags: Int) {
    val wanted = flags and grantFlags
    for (flag in listOf(grantFlags, Intent.FLAG_GRANT_READ_URI_PERMISSION)) {
      if (wanted and flag == 0) continue
      try {
        activity.contentResolver.takePersistableUriPermission(uri, flag)
        return
      } catch (_: SecurityException) {
        // not persistable with these flags
      }
    }
  }

  private fun describe(uri: Uri): JSObject {
    val doc = JSObject()
    doc.put("uri", uri.toString())
    doc.put("name", displayName(uri))
    doc.put("writable", writable(uri))
    return doc
  }

  /** The document's size from its provider, or 0 when it gives none. */
  private fun documentSize(uri: Uri): Long = try {
    activity.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
      if (c.moveToFirst() && !c.isNull(0)) c.getLong(0) else 0L
    } ?: 0L
  } catch (_: Exception) {
    0L
  }

  private fun displayName(uri: Uri): String? = try {
    activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0) else null
    }
  } catch (_: Exception) {
    null
  }

  private fun writable(uri: Uri): Boolean {
    val granted = activity.checkUriPermission(
      uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    ) == PackageManager.PERMISSION_GRANTED
    if (!granted) return false
    if (!DocumentsContract.isDocumentUri(activity, uri)) return true
    return try {
      activity.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null)?.use { c ->
        c.moveToFirst() && (c.getInt(0) and DocumentsContract.Document.FLAG_SUPPORTS_WRITE) != 0
      } ?: true
    } catch (_: Exception) {
      true
    }
  }
}

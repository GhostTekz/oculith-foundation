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
//
// Both saves first try to put the new version beside the document and swap
// it in by renames (AtomicReplace), so the document is never cut short: a
// document opened from a set folder, on a provider that renames and names
// documents by their names (local storage, USB sticks). Elsewhere (a
// document picked on its own, cloud providers) the document is truncated and
// the new version copied in, as before.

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
class LinkArgs {
  var url: String? = null
}

@InvokeArg
class DocumentUriArgs {
  lateinit var uri: String
  var progressId: String? = null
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
  // The user chose to write over a version another app saved meanwhile.
  var overwrite: Boolean = false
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
class DocumentPingArgs {
  var note: String? = null
}

@InvokeArg
class DocumentTokenArgs {
  lateinit var token: String
}

@InvokeArg
class DocumentCommitArgs {
  lateinit var token: String
  var size: Long = -1
  // What the document held when the page last read or wrote it (its length
  // and the digests of its first bytes, last bytes and the blocks between,
  // as hex): replaced only if it still holds that (SourceIdentity). Left
  // out: replaced whatever it holds.
  var expectSize: Long = -1
  var expectHead: String? = null
  var expectTail: String? = null
  var expectProbe: String? = null
}

/** The largest chunk handed out or taken in one call (bytes, before base64). */
const val CHUNK_BYTES = 2 * 1024 * 1024

// The words of a refused write: the page offers a copy (Save As) on them.
const val READ_ONLY_HERE = "this document is read-only here: use Save As"
// The provider of the picker's Documents, Images, Audio and Videos categories
// (read-only up to Android 11).
const val MEDIA_DOCUMENTS_AUTHORITY = "com.android.providers.media.documents"

@TauriPlugin
class DocumentPlugin(private val activity: Activity) : Plugin(activity) {
  // Reads and writes run off the UI thread, one at a time (and run to their
  // end before the process ends for a restart: NativeWork).
  private val io = NativeWork.register(Executors.newSingleThreadExecutor())
  // Small answers that ask the system or a document's provider (the picker's
  // answer, the shell's preferences): off the UI thread too, and never queued
  // behind a long read or save on `io`. The UI thread answers taps; a
  // provider asleep or a disk under load must not hold it.
  private val quick = Executors.newSingleThreadExecutor()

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
    // The preferences file is read (and the mark removed, to disk) off the UI thread.
    quick.execute {
      val prefs = activity.getSharedPreferences(MainActivity.SHELL_PREFS, android.content.Context.MODE_PRIVATE)
      val at = prefs.getLong(MainActivity.RENDERER_GONE_AT, 0L)
      if (at != 0L) prefs.edit().remove(MainActivity.RENDERER_GONE_AT).commit()
      val res = JSObject()
      // Only a recent one counts (the restart follows within seconds).
      res.put("gone", at != 0L && System.currentTimeMillis() - at < 5 * 60_000L)
      invoke.resolve(res)
    }
  }

  // The on-screen keyboard for the field the page put the focus in. A field
  // the user taps gets it from the system; one the page focuses itself (a
  // note opened again) gets the caret only, so the page asks for it here.
  @Command
  fun showKeyboard(invoke: Invoke) {
    activity.runOnUiThread {
      val res = JSObject()
      try {
        val view = pageView ?: activity.currentFocus
        if (view == null) {
          res.put("shown", false)
        } else {
          if (!view.hasFocus()) view.requestFocus()
          val imm = activity.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager
          res.put("shown", imm.showSoftInput(view, 0))
        }
        invoke.resolve(res)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the keyboard could not be shown")
      }
    }
  }

  // The on-screen keyboard down when nothing the page has the focus in takes
  // typing (a note closed, a dialog opened over a field). A keyboard the
  // system raised for a field that is gone stays up otherwise, and the next
  // Back only lowers it (js/mobile/soft-keyboard.js).
  @Command
  fun hideKeyboard(invoke: Invoke) {
    activity.runOnUiThread {
      val res = JSObject()
      try {
        val view = pageView ?: activity.currentFocus ?: activity.window?.decorView
        val token = view?.windowToken
        if (token == null) {
          res.put("hidden", false)
        } else {
          val imm = activity.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager
          res.put("hidden", imm.hideSoftInputFromWindow(token, 0))
        }
        invoke.resolve(res)
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the keyboard could not be lowered")
      }
    }
  }

  // A web, mail or phone address from a drawing, after a tap on it, handed
  // to the app the platform picks for it (LinkTarget): the browser, the mail
  // app, the dialer with the number filled in. No permission and no
  // <queries> entry: the start is tried, and a device without such an app
  // answers opened=false, which the page says in words.
  @Command
  fun openLink(invoke: Invoke) {
    val raw = try { invoke.parseArgs(LinkArgs::class.java).url } catch (_: Exception) { null }
    val target = LinkTarget.of(raw)
    if (target == null) {
      invoke.reject("This address cannot be opened from ${activity.getString(R.string.app_name)}.")
      return
    }
    val intent = when (target.kind) {
      LinkKind.WEB -> Intent(Intent.ACTION_VIEW, Uri.parse(target.url)).addCategory(Intent.CATEGORY_BROWSABLE)
      LinkKind.MAIL -> Intent(Intent.ACTION_SENDTO, Uri.parse(target.url))
      LinkKind.PHONE -> Intent(Intent.ACTION_DIAL, Uri.parse(target.url))
    }
    activity.runOnUiThread {
      try {
        activity.startActivity(intent)
        android.util.Log.i("OcuDocument", "openLink: ${target.kind} handed on")
        invoke.resolve(JSObject().apply { put("opened", true) })
      } catch (_: ActivityNotFoundException) {
        android.util.Log.i("OcuDocument", "openLink: no app for ${target.kind}")
        invoke.resolve(JSObject().apply { put("opened", false) })
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the link could not be opened")
      }
    }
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
    asked("pick")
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
    asked("create")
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

  // The grant is kept and the document described (the system and the
  // document's provider asked, by binder: a provider that is asleep or busy
  // can take seconds) off the UI thread, which is on its way back to the
  // page and its first tap. lastPicked answers {pending} until this is done.
  @ActivityCallback
  fun pickResult(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    val flags = result.data?.flags ?: 0
    // Kept in release builds too (Logger is debug-only): a lost pick shows
    // here whether the picker's answer reached the plugin at all.
    android.util.Log.i("OcuDocument", "pick: result ${result.resultCode}, ${if (uri != null) "a document" else "no document"}")
    val ok = result.resultCode == Activity.RESULT_OK && uri != null
    quick.execute {
      val res = JSObject()
      if (!ok || uri == null) {
        res.put("document", null)
      } else {
        keepGrant(uri, flags)
        res.put("document", describe(uri))
      }
      lastPickId += 1
      res.put("pickId", lastPickId)
      lastPick = res
      invoke.resolve(res)
      android.util.Log.i("OcuDocument", "pick: answered the page (pick ${lastPickId})")
    }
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
  private val opening = ConcurrentHashMap<String, Pair<File, Long>>()
  private val writes = ConcurrentHashMap<String, Pair<String, File>>()
  // A save by range under way: its write token -> the staged read it appends
  // to, and the CRC-32 of the new file so far (taken as it is written, so the
  // check after the replace need not read the new file again).
  private val appends = ConcurrentHashMap<String, File>()
  private val appendCrcs = ConcurrentHashMap<String, CRC32>()

  private fun stagingDir(name: String) = File(activity.cacheDir, name).apply { mkdirs() }

  // The staged copy of an open document: the page reads it by range for as
  // long as the document is open, and a save by range appends to it. It
  // lives in the app's no-backup files, not in the cache: Android empties
  // the cache when storage runs low, which took the copy from under an open
  // set (pages stopped loading, and the save failed). The room is the same
  // either way; here the system does not take it back by itself, so the
  // copy goes when its document closes (readEnd) and, for copies an earlier
  // run left, at start (load).
  private fun readStaging() = File(activity.noBackupFilesDir, ReplaceJournal.READ_FOLDER).apply { mkdirs() }

  // When each call of the open, save and export path was asked and answered,
  // in release builds too (the shell's Logger writes in debug builds only).
  // An answer that reaches the page late shows here as given on time: the
  // delay is then on its way back, not in the plugin (see ping).
  private fun asked(op: String): Long {
    android.util.Log.i("OcuDocument", "$op: asked")
    return android.os.SystemClock.elapsedRealtime()
  }

  private fun Invoke.done(op: String, since: Long, res: JSObject) {
    android.util.Log.i("OcuDocument", "$op: answered after ${android.os.SystemClock.elapsedRealtime() - since} ms")
    resolve(res)
  }

  private fun Invoke.failed(op: String, since: Long, message: String) {
    android.util.Log.i("OcuDocument", "$op: refused after ${android.os.SystemClock.elapsedRealtime() - since} ms")
    reject(message)
  }

  // A call that costs nothing, answered at once and never queued behind a
  // read or a write. The page makes it when an answer is overdue: an answer
  // has been seen to wait on its way back to the page until the next call
  // (any call) woke the channel. `note` goes to the log: the page's side of
  // the timing (which call was overdue, and when its answer came).
  @Command
  fun ping(invoke: Invoke) {
    val note = try { invoke.parseArgs(DocumentPingArgs::class.java).note } catch (_: Exception) { null }
    if (!note.isNullOrBlank()) android.util.Log.i("OcuDocument", "page: ${note.take(300)}")
    invoke.resolve(JSObject().apply { put("at", System.currentTimeMillis()) })
  }

  // The page's view (the keyboard is shown for its focused field).
  @Volatile private var pageView: android.webkit.WebView? = null

  // Replaces by a save by range that may not have finished (ReplaceJournal),
  // with the two versions each names, in the no-backup files: the system does
  // not clear that folder when storage runs low, as it may the cache.
  private val journal by lazy { ReplaceJournal(File(activity.noBackupFilesDir, ReplaceJournal.KEEP_FOLDER)) }
  // Where journals were kept before (the cache): moved over at start.
  private val cacheJournal by lazy { ReplaceJournal(File(activity.cacheDir, "save-staging")) }

  // Saves swapped in beside the document (journaled in the same journal).
  private val atomic by lazy { AtomicReplace(SafDocumentStore(activity), journal) }

  // Saves `file` (length and CRC-32 from `expected`) by a swap beside the
  // document where its provider allows: true when the document now holds it,
  // false when a swap cannot be used here and nothing was changed (the
  // caller replaces the document the old way). Throws when the swap failed
  // after it began (the document was put back, or the journal finishes it).
  // `journaled` is given the swap's journal entry before its first step.
  private fun swapIn(
    uri: Uri, file: File, expected: () -> Pair<Long, Long>, original: String = "",
    journaled: (ReplaceJournal.Entry) -> Unit = {},
  ): Boolean {
    val plan = try {
      atomic.plan(uri.toString())
    } catch (e: AtomicReplace.Unsupported) {
      android.util.Log.i("OcuDocument", "save: written over the document (${e.message})")
      return false
    }
    val (size, crc) = expected()
    val entry = plan.entry(UUID.randomUUID().toString(), original, file.path, size, crc, System.currentTimeMillis())
    journaled(entry)
    return try {
      atomic.replace(entry, file)
      android.util.Log.i("OcuDocument", "save: swapped in beside the document")
      true
    } catch (e: AtomicReplace.Unsupported) {
      android.util.Log.i("OcuDocument", "save: written over the document (${e.message})")
      false
    } catch (e: AtomicReplace.Leftover) {
      android.util.Log.w("OcuDocument", "save: swapped in; ${e.message}")
      true
    }
  }

  // A staged read now lives as long as its document is open (the page reads
  // it by range): copies left by an earlier run go at start, except the two
  // files a save by range that did not finish names in its journal (the
  // original and the checked new version).
  override fun load(webView: android.webkit.WebView) {
    super.load(webView)
    pageView = webView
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
      // Also where staged reads lived before (the cache).
      for (dir in listOf(readStaging(), File(activity.cacheDir, "read-staging"))) {
        dir.listFiles()?.forEach { if (it.path !in kept) it.delete() }
      }
    }
  }

  // The copy owns the serial I/O queue. On the short work queue only
  // inspect the length of our private file, without touching the provider.
  @Command
  fun readProgress(invoke: Invoke) {
    val key = invoke.parseArgs(DocumentTokenArgs::class.java).token
    quick.execute {
      val copy = opening[key]
      val res = JSObject()
      if (copy != null) {
        res.put("loaded", copy.first.length())
        res.put("total", copy.second)
      }
      invoke.resolve(res)
    }
  }

  @Command
  fun readBegin(invoke: Invoke) {
    val since = asked("readBegin")
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      var staged: File? = null
      val uri = Uri.parse(args.uri)
      val setBytes = documentSize(uri)
      try {
        // The set is copied here first: refused before anything is written
        // when there is no room for it, saying how much is needed.
        val free = readStaging().usableSpace
        if (setBytes > 0 && !SpaceCheck.enoughToOpen(free, setBytes)) throw IllegalStateException(SpaceCheck.openRefusal(free, setBytes))
        staged = File.createTempFile("read-", ".pdf", readStaging())
        val destination = staged
        args.progressId?.let { opening[it] = destination to setBytes }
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
        invoke.done("readBegin", since, res)
      } catch (e: Exception) {
        staged?.delete()
        // Ran out of room while copying (a provider without a size): the
        // same plain refusal, with the room left after the partial copy went.
        val message = if (SpaceCheck.isNoSpace(e)) SpaceCheck.openRefusal(readStaging().usableSpace, setBytes) else e.message
        invoke.failed("readBegin", since, message ?: "the document could not be read")
      } finally {
        args.progressId?.let { opening.remove(it) }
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

  // The staged copy of an open document made again under the same name,
  // when it is gone (the page's reads failed): the document is copied from
  // its provider as at readBegin. Answers its size; the page uses it only
  // when that is the size it opened. A copy that is still there is left.
  @Command
  fun restage(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentAppendBeginArgs::class.java)
    val since = asked("restage")
    io.execute {
      var part: File? = null
      try {
        val file = reads[args.token] ?: throw IllegalStateException("no read under way")
        val res = JSObject()
        if (file.isFile && file.length() > 0) {
          res.put("size", file.length())
          res.put("restaged", false)
          invoke.done("restage", since, res)
          return@execute
        }
        val uri = Uri.parse(args.uri)
        val dir = file.parentFile ?: readStaging()
        dir.mkdirs()
        val setBytes = documentSize(uri)
        val free = dir.usableSpace
        if (setBytes > 0 && !SpaceCheck.enoughToOpen(free, setBytes)) throw IllegalStateException(SpaceCheck.openRefusal(free, setBytes))
        part = File(dir, "part-${file.name}")
        activity.contentResolver.openInputStream(uri)?.use { input ->
          FileOutputStream(part).use { out -> input.copyTo(out, 256 * 1024) }
        } ?: throw IllegalStateException("the document could not be opened")
        if (!part.renameTo(file)) throw IllegalStateException("the staged copy could not be put in place")
        android.util.Log.w("OcuDocument", "the staged copy of an open document was gone; made again (${file.length()} bytes)")
        res.put("size", file.length())
        res.put("restaged", true)
        invoke.done("restage", since, res)
      } catch (e: Exception) {
        part?.delete()
        val message = if (SpaceCheck.isNoSpace(e)) SpaceCheck.openRefusal(readStaging().usableSpace, 0) else e.message
        invoke.failed("restage", since, message ?: "the document could not be staged again")
      }
    }
  }

  // ── Writing in chunks ─────────────────────────────────────────────────────
  @Command
  fun writeBegin(invoke: Invoke) {
    val since = asked("writeBegin")
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      try {
        val staged = File.createTempFile("save-", ".pdf", stagingDir("save-staging"))
        val token = UUID.randomUUID().toString()
        writes[token] = Pair(args.uri, staged)
        val res = JSObject()
        res.put("token", token)
        res.put("chunk", CHUNK_BYTES)
        invoke.done("writeBegin", since, res)
      } catch (e: Exception) {
        invoke.failed("writeBegin", since, e.message ?: "the document could not be written")
      }
    }
  }

  @Command
  fun writeChunk(invoke: Invoke) {
    val since = asked("writeChunk")
    val args = invoke.parseArgs(DocumentAppendArgs::class.java)
    io.execute {
      try {
        val (_, staged) = writes[args.token] ?: throw IllegalStateException("no write under way")
        val bytes = Base64.decode(args.data, Base64.DEFAULT)
        FileOutputStream(staged, true).use { it.write(bytes) }
        appendCrcs[args.token]?.update(bytes)
        invoke.done("writeChunk", since, JSObject())
      } catch (e: Exception) {
        invoke.failed("writeChunk", since, e.message ?: "the document could not be written")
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

  // Replace the document with the staged bytes (the same checks as write:
  // swapped in beside it where the provider allows, else written over it).
  @Command
  fun writeCommit(invoke: Invoke) {
    val since = asked("writeCommit")
    val args = invoke.parseArgs(DocumentCommitArgs::class.java)
    io.execute {
      val entry = writes.remove(args.token)
      if (entry == null) {
        invoke.failed("writeCommit", since, "no write under way")
        return@execute
      }
      // A save by range ends with its own checks (appendCommit), never here.
      if (appends.remove(args.token) != null) {
        appendCrcs.remove(args.token)
        entry.second.delete()
        invoke.failed("writeCommit", since, "a save by range is committed with appendCommit")
        return@execute
      }
      val (target, staged) = entry
      try {
        if (args.size >= 0 && staged.length() != args.size) {
          throw IllegalStateException("${staged.length()} of ${args.size} bytes arrived; the document was left as it was")
        }
        FileOutputStream(staged, true).use { it.fd.sync() }
        val uri = Uri.parse(target)
        if (args.expectSize >= 0) {
          requireUnchanged(uri, SourceIdentity.Expected(
            args.expectSize, args.expectHead ?: "", args.expectTail ?: "", args.expectProbe ?: "",
          ))
        }
        if (!swapIn(uri, staged, { ReplaceJournal.digest(staged.inputStream()) })) replaceDocument(uri, staged)
        staged.delete()
        invoke.done("writeCommit", since, JSObject())
      } catch (e: SecurityException) {
        staged.delete()
        invoke.failed("writeCommit", since, "$READ_ONLY_HERE (${e.message})")
      } catch (e: Exception) {
        Logger.error("document write failed: ${e.message}")
        // Refused before anything was written (the document changed, or is
        // gone): the page still holds the work, so nothing is kept here.
        if (e.message?.startsWith(SourceIdentity.CHANGED) == true) staged.delete()
        invoke.failed("writeCommit", since, readOnlyWords(e) ?: e.message ?: "the document could not be written")
      }
    }
  }

  // ── Saving by range ───────────────────────────────────────────────────────
  // The staged read `token` (readBegin) is copied into a new staged read
  // file; the page then sends the appended bytes with writeChunk and ends
  // with appendCommit (or writeAbort).
  @Command
  fun appendBegin(invoke: Invoke) {
    val since = asked("appendBegin")
    val args = invoke.parseArgs(DocumentAppendBeginArgs::class.java)
    io.execute {
      var out: File? = null
      try {
        val source = reads[args.token] ?: throw IllegalStateException("the document is not staged")
        // Gone from under the open document: said as such (the page stages
        // it again and retries), not as a save from another version.
        if (!source.isFile) throw IllegalStateException("staged-copy-gone: the staged copy of the document is no longer on the tablet")
        // Room for the new copy and the document's new version, checked
        // before anything is written.
        val free = readStaging().usableSpace
        if (!SpaceCheck.enough(free, source.length())) throw IllegalStateException(SpaceCheck.refusal(free, source.length()))
        out = File.createTempFile("read-", ".pdf", readStaging())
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
        invoke.done("appendBegin", since, res)
      } catch (e: Exception) {
        out?.delete()
        invoke.failed("appendBegin", since, e.message ?: "the document could not be saved")
      }
    }
  }

  // Check the new file, replace the document with it, check what the document
  // then holds, and hand the new file back as a staged read (its token, name
  // and size) for the page to read from. A check that fails leaves the
  // document as it was.
  @Command
  fun appendCommit(invoke: Invoke) {
    val since = asked("appendCommit")
    val args = invoke.parseArgs(DocumentAppendCommitArgs::class.java)
    io.execute {
      val entry = writes.remove(args.token)
      val source = appends.remove(args.token)
      val crc = appendCrcs.remove(args.token)
      if (entry == null || source == null || crc == null) {
        entry?.second?.delete()
        invoke.failed("appendCommit", since, "no save under way")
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
          val back = journal.release(k, readStaging())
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
        // The document must still hold what was opened (the staged copy this
        // save appends to): its length, first and last bytes. A replace of
        // this document that did not finish changed it itself: its journal
        // says so, and this save may complete it. `overwrite`: the user was
        // told and chose to write over the other version.
        val earlier = journal.forUri(target)
        if (!args.overwrite && earlier.isEmpty()) requireUnchanged(uri, SourceIdentity.of(source))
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
        // Swapped in beside the document where its provider allows (the
        // document is never cut short; the swap's own journal entry names the
        // two kept versions from its first step on). Elsewhere the document
        // is written over, with the journal written first.
        val swapped = swapIn(uri, newFile, { Pair(written.size, written.crc) }, kept[0].file.path) { record = it }
        if (!swapped) {
          try {
            journal.write(written)
          } catch (e: Exception) {
            throw IllegalStateException("the save journal could not be written (${e.message}); the document was left as it was")
          }
          record = written
          replaceDocumentVerified(uri, newFile, Pair(written.size, written.crc))
          journal.remove(written.id)
        }
        // The document verifies: both versions go back to the cache (the new
        // one is the document's read from now on).
        val newBack = journal.release(kept[1], readStaging())
        val originalBack = journal.release(kept[0], readStaging())
        if (originalBack != null) repoint(kept[0].file, originalBack)
        val current = newBack ?: out
        // The document holds a checked save now: an earlier unfinished one's
        // journal and files go (not a file a read still uses), with the
        // temporary files of an earlier swap in the folder.
        for (e in earlier) {
          atomic.dropLeftovers(e)
          settle(e, keep = current.path)
        }
        val token = UUID.randomUUID().toString()
        reads[token] = current
        val res = JSObject()
        res.put("token", token)
        res.put("file", current.name)
        res.put("size", current.length())
        // How the document was replaced, and whether opening it from a set
        // folder would have had it swapped in (the page hints at that, once).
        res.put("swapped", swapped)
        res.put("folderHint", !swapped && atomic.folderWouldSwap(target))
        invoke.done("appendCommit", since, res)
      } catch (e: SecurityException) {
        // Refused before anything was written: nothing to keep.
        record?.let { journal.remove(it.id) }
        putBack()
        out.delete()
        invoke.failed("appendCommit", since, "$READ_ONLY_HERE (${e.message})")
      } catch (e: Exception) {
        Logger.error("save by range failed: ${e.message}")
        // Before the journal the document is untouched: the new file goes.
        // After it, both files stay (the journal keeps them at the next
        // start). A swap that put the document back took its journal with
        // it: then, too, the document is as it was and the new file goes.
        if (record?.let { journal.find(it.id) } == null) {
          putBack()
          out.delete()
        }
        invoke.failed("appendCommit", since, readOnlyWords(e) ?: e.message ?: "the document could not be saved")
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
    val since = asked("pendingSaves")
    val args = invoke.parseArgs(DocumentPendingArgs::class.java)
    io.execute {
      try {
        val list = JSArray()
        for (e in args.uri?.let { journal.forUri(it) } ?: journal.entries()) {
          if (e.swap) {
            // A swap beside the document: finished or put back here when what
            // the folder holds says how; asked about only when it does not.
            when (val outcome = atomic.recover(e, candidateOf(e))) {
              AtomicReplace.Outcome.Finished, AtomicReplace.Outcome.RolledBack -> {
                android.util.Log.i("OcuDocument", "an interrupted save was ${if (outcome == AtomicReplace.Outcome.Finished) "finished" else "let go; the document is as it was"}")
                settle(e)
                continue
              }
              AtomicReplace.Outcome.Leftovers -> continue
              is AtomicReplace.Outcome.Ask -> {
                android.util.Log.w("OcuDocument", "an interrupted save is asked about: ${outcome.why}")
                list.put(JSObject().apply {
                  put("id", e.id)
                  put("uri", e.uri)
                  put("name", e.name)
                  put("size", e.size)
                  put("state", outcome.state.name.lowercase())
                  put("kept", File(e.candidate).isFile || File(e.original).isFile)
                })
                continue
              }
            }
          }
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
        invoke.done("pendingSaves", since, JSObject().apply { put("pending", list) })
      } catch (e: Exception) {
        invoke.failed("pendingSaves", since, e.message ?: "the interrupted saves could not be checked")
      }
    }
  }

  // Length and CRC-32 of a journal's new file, or null when it is gone.
  private fun candidateOf(e: ReplaceJournal.Entry): Pair<Long, Long>? {
    val file = File(e.candidate)
    return when {
      !file.isFile -> null
      file.length() != e.size -> Pair(file.length(), -1L)
      else -> ReplaceJournal.digest(file.inputStream())
    }
  }

  private fun stateOf(e: ReplaceJournal.Entry): ReplaceJournal.State {
    val candidate = candidateOf(e)
    val uri = Uri.parse(e.uri)
    return ReplaceJournal.state(e, candidate,
      { activity.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } },
      { activity.contentResolver.openInputStream(uri)?.let { ReplaceJournal.digest(it) } })
  }

  // Restore: write the journal's checked new file into the document again
  // (swapped in beside it where the provider allows, else written over it
  // and read back), and only then let the journal and its files go.
  @Command
  fun restoreSaved(invoke: Invoke) {
    val since = asked("restoreSaved")
    val args = invoke.parseArgs(DocumentJournalArgs::class.java)
    io.execute {
      try {
        val e = journal.find(args.id) ?: throw IllegalStateException("this interrupted save is no longer kept")
        val file = File(e.candidate)
        if (!file.isFile || ReplaceJournal.digest(file.inputStream()) != Pair(e.size, e.crc)) {
          throw IllegalStateException("the saved version is no longer intact; nothing was changed")
        }
        val uri = Uri.parse(e.uri)
        if (!swapIn(uri, file, { Pair(e.size, e.crc) })) replaceDocumentVerified(uri, file, Pair(e.size, e.crc))
        // A swap's temporary files in the folder go with its journal.
        atomic.dropLeftovers(e)
        settle(e)
        invoke.done("restoreSaved", since, JSObject().apply { put("restored", true) })
      } catch (e: SecurityException) {
        invoke.failed("restoreSaved", since, "this document is read-only here (${e.message}); the saved version is kept")
      } catch (e: Exception) {
        Logger.error("restore of an interrupted save failed: ${e.message}")
        invoke.failed("restoreSaved", since, e.message ?: "the saved version could not be restored; it is kept")
      }
    }
  }

  // A version an interrupted save keeps, through the share sheet (Export a
  // copy, or a document that cannot be opened any more), under the
  // document's name: the kept file has its staged name (read-<n>.pdf) and
  // Android lets an app make no hard link, so the name goes with the URI,
  // which the app's FileProvider gives the receiving app as the file's name.
  // The file is shared from the journal's folder, which
  // res/xml/file_paths.xml names for the FileProvider. The journal stays.
  @Command
  fun exportSaved(invoke: Invoke) {
    val since = asked("exportSaved")
    val args = invoke.parseArgs(DocumentJournalArgs::class.java)
    io.execute {
      try {
        val e = journal.find(args.id) ?: throw IllegalStateException("this interrupted save is no longer kept")
        // The new version when it is there and whole, else the version before
        // the save (an unrestorable save still has that to give).
        val candidate = File(e.candidate)
        val file = if (candidate.isFile && candidate.length() == e.size) candidate
          else File(e.original).takeIf { it.isFile } ?: throw IllegalStateException("no version of this save is kept any more")
        val name = ReplaceJournal.shareName(e.name)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file, name)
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
            invoke.done("exportSaved", since, JSObject().apply { put("shared", true) })
          } catch (_: ActivityNotFoundException) {
            invoke.failed("exportSaved", since, "no app on this tablet can receive this file")
          } catch (ex: Exception) {
            invoke.failed("exportSaved", since, ex.message ?: "the share sheet could not be opened")
          }
        }
      } catch (e: Exception) {
        invoke.failed("exportSaved", since, e.message ?: "the saved version could not be shared")
      }
    }
  }

  // An interrupted save with nothing to restore from, settled by the user (a
  // copy exported, or "I have another copy"): its journal goes, with the
  // version it still kept. Refused while the saved version is intact: that
  // one is restored or exported, never dropped. A swap's temporary files in
  // the document's folder are not touched (one may be the only whole
  // version left; it is the user's to keep or remove).
  @Command
  fun forgetSaved(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentJournalArgs::class.java)
    io.execute {
      try {
        val e = journal.find(args.id)
        if (e != null) {
          if (!ReplaceJournal.mayForget(e, candidateOf(e))) {
            throw IllegalStateException("the saved version is intact: restore or export it; it is kept")
          }
          settle(e)
          android.util.Log.i("OcuDocument", "an interrupted save with nothing to restore was settled by the user")
        }
        invoke.resolve(JSObject().apply { put("forgotten", true) })
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the interrupted save could not be settled")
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

  // Refuses (SourceIdentity.CHANGED) when the document no longer holds
  // `expected`: another app saved it, or it is gone. Read through one file
  // descriptor, at positions. Where the provider hands out a stream instead
  // of a file, a read at a position fails: such a document is compared by
  // its length (when the provider gives one) and nothing else, and what
  // cannot be compared counts as unchanged.
  private fun requireUnchanged(uri: Uri, expected: SourceIdentity.Expected) {
    val descriptor = try {
      activity.contentResolver.openFileDescriptor(uri, "r")
    } catch (_: FileNotFoundException) {
      throw IllegalStateException("${SourceIdentity.CHANGED}: missing; the document is no longer there")
    }
    // No descriptor: the provider gives nothing to compare.
    if (descriptor == null) return
    val how = descriptor.use { pfd ->
      // The descriptor stays the provider's to close (`use` above): the
      // channel only reads through it.
      val channel = java.io.FileInputStream(pfd.fileDescriptor).channel
      SourceIdentity.differs(expected, object : SourceIdentity.Source {
        override val size: Long = pfd.statSize
        override fun read(position: Long, length: Int): ByteArray? = try {
          val buffer = java.nio.ByteBuffer.allocate(length)
          var at = position
          while (buffer.hasRemaining()) {
            val n = channel.read(buffer, at)
            if (n < 0) break
            at += n
          }
          buffer.array().copyOf(buffer.position())
        } catch (_: Exception) {
          null
        }
      })
    }
    if (how != null) {
      throw IllegalStateException("${SourceIdentity.CHANGED}: $how; the document was changed by another app since it was opened and was left as it was")
    }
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
  // first; then swapped in beside the document where the provider allows,
  // else the document is truncated ("wt") and the length checked after.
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
        if (swapIn(uri, staged, { ReplaceJournal.digest(staged.inputStream()) })) {
          staged.delete()
          invoke.resolve(JSObject())
          return@execute
        }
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
        invoke.reject("$READ_ONLY_HERE (${e.message})")
      } catch (e: Exception) {
        Logger.error("document write failed: ${e.message}")
        invoke.reject(readOnlyWords(e) ?: e.message ?: "the document could not be written")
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

  // A write the provider refused, in the words the page knows
  // (read-only-document.js): the media store refuses every mode but "r"
  // with IllegalArgumentException("Media is read-only"), other providers
  // with a SecurityException or their own read-only words. Null for any
  // other failure.
  private fun readOnlyWords(e: Exception): String? =
    if (e is IllegalArgumentException || e.message?.contains("read-only", ignoreCase = true) == true) {
      "$READ_ONLY_HERE (${e.message})"
    } else {
      null
    }

  // Whether a save may write over the document. Read-only only where a write
  // is known to fail: a media-store document up to Android 11, or no write
  // grant. A provider's FLAG_SUPPORTS_WRITE is not consulted: the media store
  // writes its documents from Android 12 on without setting it. Any other
  // refusal is told at the write (READ_ONLY_HERE) and a copy offered.
  private fun writable(uri: Uri): Boolean {
    // Up to Android 11 the media store's documents (the picker's Documents,
    // Images, Audio and Videos categories) open for reading only ("Media is
    // read-only"); later versions write them.
    if (uri.authority == MEDIA_DOCUMENTS_AUTHORITY && android.os.Build.VERSION.SDK_INT <= android.os.Build.VERSION_CODES.R) return false
    // The app's own copy of a drawing handed over (adopt): always its own to write.
    if (uri.authority == "${activity.packageName}.fileprovider") return true
    return activity.checkUriPermission(
      uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    ) == PackageManager.PERMISSION_GRANTED
  }
}

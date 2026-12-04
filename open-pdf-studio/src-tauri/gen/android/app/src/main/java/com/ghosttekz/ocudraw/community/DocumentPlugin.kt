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

import android.app.Activity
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
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.util.UUID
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
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the document could not be kept")
      }
    }
  }

  // ── Reading in chunks ─────────────────────────────────────────────────────
  private val reads = ConcurrentHashMap<String, File>()
  private val writes = ConcurrentHashMap<String, Pair<String, File>>()

  private fun stagingDir(name: String) = File(activity.cacheDir, name).apply { mkdirs() }

  // A staged read now lives as long as its document is open (the page reads
  // it by range): copies left by an earlier run go at start.
  override fun load(webView: android.webkit.WebView) {
    super.load(webView)
    io.execute { File(activity.cacheDir, "read-staging").listFiles()?.forEach { it.delete() } }
  }

  @Command
  fun readBegin(invoke: Invoke) {
    val args = invoke.parseArgs(DocumentUriArgs::class.java)
    io.execute {
      var staged: File? = null
      try {
        staged = File.createTempFile("read-", ".pdf", stagingDir("read-staging"))
        activity.contentResolver.openInputStream(Uri.parse(args.uri))?.use { input ->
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
        invoke.reject(e.message ?: "the document could not be read")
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

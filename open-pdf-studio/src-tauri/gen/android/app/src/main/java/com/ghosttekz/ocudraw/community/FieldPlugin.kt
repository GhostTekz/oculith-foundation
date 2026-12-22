package com.ghosttekz.ocudraw.community

// Field features of the tablet editor, for src-tauri/src/mobile_field.rs:
// keeping the screen on while a drawing is worked on, the system share sheet
// for exports, and a photo from the system camera.
//
// Android 18 drops the implicit URI grants on ACTION_SEND,
// ACTION_SEND_MULTIPLE and ACTION_IMAGE_CAPTURE: every content URI handed to
// another app here carries explicit FLAG_GRANT_* flags and a ClipData, so the
// grant does not depend on the platform copying EXTRA_STREAM / EXTRA_OUTPUT.
//
// Threading: file work runs on `io` (one background thread); window flags and
// starting activities run on the UI thread. Nothing blocks the UI thread.

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.view.WindowManager
import android.webkit.WebView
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
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

@InvokeArg
class KeepAwakeArgs {
  var on: Boolean = false
}

@InvokeArg
class ShareBeginArgs {
  var name: String? = null
  var mime: String? = null
}

@InvokeArg
class ShareChunkArgs {
  lateinit var token: String
  lateinit var data: String
}

@InvokeArg
class ShareCommitArgs {
  var tokens: List<String> = emptyList()
  var sizes: List<Long> = emptyList()
  var title: String? = null
  var subject: String? = null
}

@InvokeArg
class FolderArgs {
  var tree: String? = null
  var depth: Int = 3
  var name: String? = null
  var mime: String? = null
}

@InvokeArg
class PrintArgs {
  lateinit var token: String
  var size: Long = -1
  var name: String? = null
}

@InvokeArg
class PickArgs {
  var mimes: List<String> = emptyList()
  var multiple: Boolean = false
}

@InvokeArg
class CameraArgs {
  var maxEdge: Int = 2048
}

/** Largest share chunk taken in one call (bytes, before base64). */
const val SHARE_CHUNK_BYTES = 2 * 1024 * 1024

@TauriPlugin
class FieldPlugin(private val activity: Activity) : Plugin(activity) {
  private val io = Executors.newSingleThreadExecutor()
  private var webView: WebView? = null

  override fun load(webView: WebView) {
    this.webView = webView
    watchRestrictions()
    // Leftovers of earlier runs: shared files the receiving app has had a
    // day to read, camera files of a capture that never came back.
    io.execute {
      pruneOlderThan(File(activity.cacheDir, "share"), DAY_MS)
      pruneOlderThan(File(activity.cacheDir, "camera"), DAY_MS, keep = pendingCameraFile()?.name)
    }
  }

  override fun onDestroy(activity: androidx.appcompat.app.AppCompatActivity) {
    restrictionsReceiver?.let { try { activity.unregisterReceiver(it) } catch (_: Exception) { /* not registered */ } }
    restrictionsReceiver = null
    webView = null
    super.onDestroy(activity)
  }

  /** Dispatch a window event in the page (UI thread; no-op without a page). */
  internal fun sendToPage(script: String) {
    activity.runOnUiThread {
      try { webView?.evaluateJavascript(script, null) } catch (_: Exception) { /* no page */ }
    }
  }

  // ── Keep the screen on ────────────────────────────────────────────────────
  // A window flag, not a wake lock: it holds only while the window is shown,
  // and ends by itself when the app goes to the background.
  @Command
  fun keepAwake(invoke: Invoke) {
    val args = invoke.parseArgs(KeepAwakeArgs::class.java)
    activity.runOnUiThread {
      if (args.on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      invoke.resolve(JSObject().apply { put("on", args.on) })
    }
  }

  // ── Company presets (managed configurations) ─────────────────────────────
  // The values an EMM or device policy app set for this app
  // (xml/app_restrictions.xml), as plain strings; the page validates and
  // applies them (js/core/managed-config.js). A change while the app runs
  // reaches the page as the window event ocudraw:restrictions-changed.
  @Command
  fun restrictions(invoke: Invoke) {
    io.execute {
      try {
        val manager = activity.getSystemService(Context.RESTRICTIONS_SERVICE) as android.content.RestrictionsManager
        val bundle = manager.applicationRestrictions
        val out = JSObject()
        for (key in bundle.keySet()) {
          when (val v = bundle.get(key)) {
            is String -> out.put(key, v.take(4000))
            is Boolean -> out.put(key, if (v) "on" else "off")
            is Int -> out.put(key, v.toString())
            else -> { /* bundles and arrays are not used by these presets */ }
          }
        }
        invoke.resolve(JSObject().apply { put("values", out) })
      } catch (e: Exception) {
        invoke.resolve(JSObject().apply { put("values", JSObject()) })
      }
    }
  }

  private var restrictionsReceiver: android.content.BroadcastReceiver? = null

  private fun watchRestrictions() {
    if (restrictionsReceiver != null) return
    val receiver = object : android.content.BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        sendToPage("window.dispatchEvent(new Event('ocudraw:restrictions-changed'))")
      }
    }
    try {
      androidx.core.content.ContextCompat.registerReceiver(activity, receiver,
        android.content.IntentFilter(Intent.ACTION_APPLICATION_RESTRICTIONS_CHANGED),
        androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED)
      restrictionsReceiver = receiver
    } catch (e: Exception) {
      Logger.error("managed configuration changes cannot be watched: ${e.message}")
    }
  }

  // ── Haptic tick ─────────────────────────────────────────────────────────
  // A short confirmation on the page's view (a placed count). No VIBRATE
  // permission: performHapticFeedback follows the user's touch-feedback
  // setting, so it is silent when they turned it off.
  @Command
  fun haptic(invoke: Invoke) {
    activity.runOnUiThread {
      val view = webView
      val done = if (view == null) false else {
        val kind = if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
        view.performHapticFeedback(kind)
      }
      invoke.resolve(JSObject().apply { put("done", done) })
    }
  }

  // ── Share sheet ───────────────────────────────────────────────────────────
  // The page stages each file in chunks (shareBegin, shareChunk), then
  // shareCommit hands one file (ACTION_SEND) or several (ACTION_SEND_MULTIPLE)
  // to the system chooser through the app's FileProvider.
  private val shares = ConcurrentHashMap<String, Pair<File, String>>()

  @Command
  fun shareBegin(invoke: Invoke) {
    val args = invoke.parseArgs(ShareBeginArgs::class.java)
    io.execute {
      try {
        val token = UUID.randomUUID().toString()
        val dir = File(File(activity.cacheDir, "share"), token).apply { mkdirs() }
        val file = File(dir, safeName(args.name, "export.pdf"))
        file.writeBytes(ByteArray(0))
        shares[token] = Pair(file, plainMime(args.mime))
        invoke.resolve(JSObject().apply {
          put("token", token)
          put("chunk", SHARE_CHUNK_BYTES)
        })
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the file could not be prepared for sharing")
      }
    }
  }

  @Command
  fun shareChunk(invoke: Invoke) {
    val args = invoke.parseArgs(ShareChunkArgs::class.java)
    io.execute {
      try {
        val (file, _) = shares[args.token] ?: throw IllegalStateException("no share under way")
        val bytes = Base64.decode(args.data, Base64.DEFAULT)
        if (bytes.size > SHARE_CHUNK_BYTES) throw IllegalArgumentException("chunk too large")
        FileOutputStream(file, true).use { it.write(bytes) }
        invoke.resolve(JSObject())
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the file could not be prepared for sharing")
      }
    }
  }

  @Command
  fun shareAbort(invoke: Invoke) {
    val args = invoke.parseArgs(ShareChunkArgs::class.java)
    io.execute {
      shares.remove(args.token)?.first?.parentFile?.deleteRecursively()
      invoke.resolve(JSObject())
    }
  }

  @Command
  fun shareCommit(invoke: Invoke) {
    val args = invoke.parseArgs(ShareCommitArgs::class.java)
    io.execute {
      val staged = args.tokens.map { shares.remove(it) }
      try {
        if (staged.isEmpty() || staged.any { it == null }) throw IllegalStateException("no share under way")
        val files = staged.filterNotNull()
        files.forEachIndexed { i, (file, _) ->
          val want = args.sizes.getOrNull(i) ?: -1L
          if (want >= 0 && file.length() != want) {
            throw IllegalStateException("${file.length()} of $want bytes of ${file.name} arrived; nothing was shared")
          }
        }
        val authority = "${activity.packageName}.fileprovider"
        val uris = files.map { (file, _) -> FileProvider.getUriForFile(activity, authority, file) }
        val mimes = files.map { it.second }.distinct()
        val send = if (uris.size == 1) {
          Intent(Intent.ACTION_SEND).apply {
            type = mimes[0]
            putExtra(Intent.EXTRA_STREAM, uris[0])
          }
        } else {
          Intent(Intent.ACTION_SEND_MULTIPLE).apply {
            type = if (mimes.size == 1) mimes[0] else commonMime(mimes)
            putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
          }
        }
        args.subject?.takeIf { it.isNotBlank() }?.let { send.putExtra(Intent.EXTRA_SUBJECT, it.take(200)) }
        // The explicit grant (Android 18): the ClipData carries every URI.
        val clip = ClipData.newUri(activity.contentResolver, files[0].first.name, uris[0])
        for (i in 1 until uris.size) clip.addItem(ClipData.Item(uris[i]))
        send.clipData = clip
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val chooser = Intent.createChooser(send, args.title?.take(120))
        chooser.clipData = clip
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.runOnUiThread {
          try {
            activity.startActivity(chooser)
            invoke.resolve(JSObject().apply { put("shared", files.size) })
          } catch (e: ActivityNotFoundException) {
            invoke.reject("no app on this tablet can receive this file")
          } catch (e: Exception) {
            invoke.reject(e.message ?: "the share sheet could not be opened")
          }
        }
      } catch (e: Exception) {
        staged.filterNotNull().forEach { it.first.parentFile?.deleteRecursively() }
        invoke.reject(e.message ?: "the file could not be shared")
      }
    }
  }

  // ── Any file from the system picker ─────────────────────────────────────
  // ACTION_OPEN_DOCUMENT for files other than drawings (XFDF, symbols,
  // photos, tool sets): one or several, read once under the picker's grant
  // (no lasting grant is taken). Several media types go in EXTRA_MIME_TYPES;
  // many providers know no type for .xfdf, so callers check the content.
  @Command
  fun pickFile(invoke: Invoke) {
    lastPickedFiles = null
    val args = invoke.parseArgs(PickArgs::class.java)
    val mimes = args.mimes.filter { Regex("^[a-z*]+/[a-z0-9.+*-]+$").matches(it) }
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = if (mimes.size == 1) mimes[0] else "*/*"
      if (mimes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
      putExtra(Intent.EXTRA_ALLOW_MULTIPLE, args.multiple)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
      startActivityForResult(invoke, intent, "pickFileResult")
    } catch (e: ActivityNotFoundException) {
      invoke.reject("no file picker on this tablet")
    }
  }

  @ActivityCallback
  fun pickFileResult(invoke: Invoke, result: ActivityResult) {
    val data = result.data
    val uris = mutableListOf<Uri>()
    if (result.resultCode == Activity.RESULT_OK && data != null) {
      val clip = data.clipData
      if (clip != null) for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) }
      else data.data?.let { uris.add(it) }
    }
    io.execute {
      val files = org.json.JSONArray()
      for (uri in uris.take(100)) {
        var name: String? = null
        var size = -1L
        try {
          activity.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) { name = c.getString(0); if (!c.isNull(1)) size = c.getLong(1) }
          }
        } catch (_: Exception) { /* name unknown */ }
        files.put(JSObject().apply { put("uri", uri.toString()); put("name", name ?: "file"); put("size", size) })
      }
      val res = JSObject().apply { put("files", files) }
      // Kept until the page asks (lastPickedFiles): the answer to the call
      // itself was sometimes lost after a slow start, as DocumentPlugin's was.
      lastPickedFiles = res
      invoke.resolve(res)
    }
  }

  @Volatile private var lastPickedFiles: JSObject? = null

  /** The last general-picker answer, once; {pending: true} while there is none. */
  @Command
  fun lastPickedFiles(invoke: Invoke) {
    val res = lastPickedFiles
    lastPickedFiles = null
    invoke.resolve(res ?: JSObject().apply { put("pending", true) })
  }

  // ── Printing through Android's print framework ──────────────────────────
  // The page stages the PDF like a share (shareBegin/shareChunk), then
  // printPdf hands it to PrintManager: the system dialog picks the printer
  // (or Save as PDF) and the pages. The staged file is deleted when the
  // print job is finished or cancelled.
  @Command
  fun printPdf(invoke: Invoke) {
    val args = invoke.parseArgs(PrintArgs::class.java)
    val staged = shares.remove(args.token)
    if (staged == null) {
      invoke.reject("no print under way")
      return
    }
    val file = staged.first
    if (args.size >= 0 && file.length() != args.size) {
      file.parentFile?.deleteRecursively()
      invoke.reject("${file.length()} of ${args.size} bytes arrived; nothing was printed")
      return
    }
    val jobName = safeName(args.name, "drawing.pdf")
    val adapter = object : android.print.PrintDocumentAdapter() {
      override fun onLayout(oldAttributes: android.print.PrintAttributes?, newAttributes: android.print.PrintAttributes?,
                            cancellationSignal: android.os.CancellationSignal?, callback: android.print.PrintDocumentAdapter.LayoutResultCallback, extras: Bundle?) {
        if (cancellationSignal?.isCanceled == true) { callback.onLayoutCancelled(); return }
        val info = android.print.PrintDocumentInfo.Builder(jobName)
          .setContentType(android.print.PrintDocumentInfo.CONTENT_TYPE_DOCUMENT).build()
        callback.onLayoutFinished(info, oldAttributes != newAttributes)
      }

      override fun onWrite(pages: Array<out android.print.PageRange>?, destination: android.os.ParcelFileDescriptor,
                           cancellationSignal: android.os.CancellationSignal?, callback: android.print.PrintDocumentAdapter.WriteResultCallback) {
        // The framework calls onWrite on the main thread: copy on `io`.
        io.execute {
          try {
            file.inputStream().use { input ->
              FileOutputStream(destination.fileDescriptor).use { out -> input.copyTo(out, 256 * 1024) }
            }
            if (cancellationSignal?.isCanceled == true) callback.onWriteCancelled()
            else callback.onWriteFinished(arrayOf(android.print.PageRange.ALL_PAGES))
          } catch (e: Exception) {
            callback.onWriteFailed(e.message)
          }
        }
      }

      override fun onFinish() {
        io.execute { file.parentFile?.deleteRecursively() }
      }
    }
    activity.runOnUiThread {
      try {
        val manager = activity.getSystemService(Context.PRINT_SERVICE) as android.print.PrintManager
        manager.print(jobName, adapter, null)
        invoke.resolve(JSObject().apply { put("printing", true) })
      } catch (e: Exception) {
        io.execute { file.parentFile?.deleteRecursively() }
        invoke.reject(e.message ?: "printing is not available on this tablet")
      }
    }
  }

  // ── Set folder (a document tree chosen once) ────────────────────────────
  // ACTION_OPEN_DOCUMENT_TREE with a persisted read and write grant: the
  // folder of a drawing set on the tablet, a USB stick or a cloud provider.
  // Its PDFs are listed (subfolders to `depth`), opened by their document
  // URIs (DocumentPlugin reads them under the tree grant), and new files
  // can be created in it. At most 512 grants persist per app (AOSP), so a
  // released folder gives its grant back.
  @Command
  fun folderPick(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
    }
    try {
      startActivityForResult(invoke, intent, "folderPickResult")
    } catch (e: ActivityNotFoundException) {
      invoke.reject("no folder picker on this tablet")
    }
  }

  @ActivityCallback
  fun folderPickResult(invoke: Invoke, result: ActivityResult) {
    val tree = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || tree == null) {
      invoke.resolve(JSObject().apply { put("tree", null) })
      return
    }
    io.execute {
      try {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        try {
          activity.contentResolver.takePersistableUriPermission(tree, flags)
        } catch (_: SecurityException) {
          activity.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        invoke.resolve(JSObject().apply {
          put("tree", tree.toString())
          put("name", treeName(tree))
        })
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the folder could not be kept")
      }
    }
  }

  /** The PDFs in a set folder: [{ uri, name, path, size, modified }]. */
  @Command
  fun folderList(invoke: Invoke) {
    val args = invoke.parseArgs(FolderArgs::class.java)
    io.execute {
      try {
        val tree = Uri.parse(args.tree ?: throw IllegalArgumentException("no folder"))
        val root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        val files = org.json.JSONArray()
        var count = 0
        fun walk(docId: String, prefix: String, depth: Int) {
          if (count >= MAX_LISTED) return
          val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
          activity.contentResolver.query(children, arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED), null, null, null)?.use { c ->
            while (c.moveToNext() && count < MAX_LISTED) {
              val id = c.getString(0) ?: continue
              val name = c.getString(1) ?: continue
              val mime = c.getString(2) ?: ""
              if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                if (depth > 0 && !name.startsWith(".")) walk(id, "$prefix$name/", depth - 1)
              } else if (mime == "application/pdf" || name.endsWith(".pdf", ignoreCase = true)) {
                files.put(JSObject().apply {
                  put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString())
                  put("name", name)
                  put("path", "$prefix$name")
                  put("size", if (c.isNull(3)) -1L else c.getLong(3))
                  put("modified", if (c.isNull(4)) 0L else c.getLong(4))
                })
                count++
              }
            }
          }
        }
        walk(DocumentsContract.getDocumentId(root), "", args.depth.coerceIn(0, 6))
        invoke.resolve(JSObject().apply {
          put("files", files)
          put("truncated", count >= MAX_LISTED)
          put("name", treeName(tree))
        })
      } catch (e: SecurityException) {
        invoke.reject("access to this folder was taken back; choose it again")
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the folder could not be read")
      }
    }
  }

  /** A new, empty file in the folder (an export next to the drawings): its URI. */
  @Command
  fun folderCreate(invoke: Invoke) {
    val args = invoke.parseArgs(FolderArgs::class.java)
    io.execute {
      try {
        val tree = Uri.parse(args.tree ?: throw IllegalArgumentException("no folder"))
        val root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        val created = DocumentsContract.createDocument(activity.contentResolver, root, plainMime(args.mime), safeName(args.name, "export"))
          ?: throw IllegalStateException("the folder did not accept a new file")
        invoke.resolve(JSObject().apply { put("uri", created.toString()) })
      } catch (e: Exception) {
        invoke.reject(e.message ?: "the file could not be created in the folder")
      }
    }
  }

  /** Gives a folder's grant back (the folder was removed from the list). */
  @Command
  fun folderRelease(invoke: Invoke) {
    val args = invoke.parseArgs(FolderArgs::class.java)
    io.execute {
      try {
        val tree = Uri.parse(args.tree ?: "")
        activity.contentResolver.releasePersistableUriPermission(tree,
          Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      } catch (_: Exception) { /* not held any more */ }
      invoke.resolve(JSObject())
    }
  }

  /** The folders this app still holds a grant for. */
  @Command
  fun folderKnown(invoke: Invoke) {
    io.execute {
      val trees = org.json.JSONArray()
      for (p in activity.contentResolver.persistedUriPermissions) {
        if (DocumentsContract.isTreeUri(p.uri)) trees.put(JSObject().apply {
          put("tree", p.uri.toString())
          put("name", treeName(p.uri))
          put("write", p.isWritePermission)
        })
      }
      invoke.resolve(JSObject().apply { put("trees", trees) })
    }
  }

  private fun treeName(tree: Uri): String = try {
    val root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
    activity.contentResolver.query(root, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0) else null
    } ?: (tree.lastPathSegment ?: "Folder")
  } catch (_: Exception) {
    tree.lastPathSegment ?: "Folder"
  }

  // ── Camera ────────────────────────────────────────────────────────────────
  // ACTION_IMAGE_CAPTURE writes the full photo into a file of ours
  // (EXTRA_OUTPUT through the FileProvider, with explicit read and write
  // grants). The app does not declare the CAMERA permission: declaring it
  // without holding it would make this intent throw.
  //
  // The camera app may run long enough for Android to end this process. The
  // pending file name is kept in the app's preferences, so the next run
  // finds the photo (cameraRecover) instead of losing it.
  @Volatile private var cameraMaxEdge = 2048

  @Command
  fun cameraCapture(invoke: Invoke) {
    val args = invoke.parseArgs(CameraArgs::class.java)
    cameraMaxEdge = args.maxEdge.coerceIn(256, 8192)
    try {
      val dir = File(activity.cacheDir, "camera").apply { mkdirs() }
      val file = File(dir, "photo-${UUID.randomUUID()}.jpg")
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
        putExtra(MediaStore.EXTRA_OUTPUT, uri)
        clipData = ClipData.newRawUri("photo", uri)
        addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      prefs().edit().putString(PENDING_CAMERA, file.name).putInt(PENDING_EDGE, cameraMaxEdge).apply()
      startActivityForResult(invoke, intent, "cameraResult")
    } catch (e: ActivityNotFoundException) {
      clearPendingCamera()
      invoke.reject("no camera app on this tablet")
    } catch (e: Exception) {
      clearPendingCamera()
      invoke.reject(e.message ?: "the camera could not be opened")
    }
  }

  @ActivityCallback
  fun cameraResult(invoke: Invoke, result: ActivityResult) {
    val file = pendingCameraFile()
    clearPendingCamera()
    if (result.resultCode != Activity.RESULT_OK || file == null || !file.exists() || file.length() == 0L) {
      file?.delete()
      invoke.resolve(JSObject().apply { put("photo", null) })
      return
    }
    val edge = cameraMaxEdge
    io.execute { resolvePhoto(invoke, file, edge) }
  }

  /** A photo taken while this process was ended (see above), once; else {photo: null}. */
  @Command
  fun cameraRecover(invoke: Invoke) {
    // At every start: the preferences file and the photo are read off the UI thread.
    io.execute {
      val file = pendingCameraFile()
      val edge = prefs().getInt(PENDING_EDGE, 2048)
      clearPendingCamera()
      if (file == null || !file.exists() || file.length() == 0L) {
        file?.delete()
        invoke.resolve(JSObject().apply { put("photo", null) })
      } else {
        resolvePhoto(invoke, file, edge)
      }
    }
  }

  private fun resolvePhoto(invoke: Invoke, file: File, maxEdge: Int) {
    try {
      val photo = downscale(file, maxEdge)
      invoke.resolve(JSObject().apply { put("photo", photo) })
    } catch (e: OutOfMemoryError) {
      invoke.reject("the photo is too large for this tablet's memory")
    } catch (e: Exception) {
      invoke.reject(e.message ?: "the photo could not be read")
    } finally {
      file.delete()
    }
  }

  // Decode at the smallest power-of-two sample that still covers maxEdge,
  // turn it upright (EXIF orientation), scale to maxEdge and encode as JPEG.
  // The capture date travels separately: the re-encoded JPEG has no EXIF.
  private fun downscale(file: File, maxEdge: Int): JSObject {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw IllegalStateException("the camera did not write a photo")
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxEdge) sample *= 2
    val decoded = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
      ?: throw IllegalStateException("the photo could not be decoded")
    val exif = try { ExifInterface(file.path) } catch (_: Exception) { null }
    val degrees = when (exif?.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
      ExifInterface.ORIENTATION_ROTATE_90 -> 90f
      ExifInterface.ORIENTATION_ROTATE_180 -> 180f
      ExifInterface.ORIENTATION_ROTATE_270 -> 270f
      else -> 0f
    }
    val longest = maxOf(decoded.width, decoded.height)
    val scale = if (longest > maxEdge) maxEdge.toFloat() / longest else 1f
    val matrix = Matrix().apply {
      postScale(scale, scale)
      if (degrees != 0f) postRotate(degrees)
    }
    val upright = if (scale != 1f || degrees != 0f) {
      Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
    } else decoded
    try {
      val out = java.io.ByteArrayOutputStream()
      upright.compress(Bitmap.CompressFormat.JPEG, 88, out)
      return JSObject().apply {
        put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
        put("width", upright.width)
        put("height", upright.height)
        put("mime", "image/jpeg")
        put("name", file.name)
        put("date", exif?.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) ?: exif?.getAttribute(ExifInterface.TAG_DATETIME))
      }
    } finally {
      if (upright !== decoded) upright.recycle()
      decoded.recycle()
    }
  }

  private fun prefs() = activity.getSharedPreferences("ocudraw-field", Context.MODE_PRIVATE)

  private fun pendingCameraFile(): File? =
    prefs().getString(PENDING_CAMERA, null)?.let { File(File(activity.cacheDir, "camera"), it) }

  private fun clearPendingCamera() {
    prefs().edit().remove(PENDING_CAMERA).remove(PENDING_EDGE).apply()
  }

  companion object {
    private const val DAY_MS = 24L * 60 * 60 * 1000
    private const val MAX_LISTED = 5000
    private const val PENDING_CAMERA = "camera.pending"
    private const val PENDING_EDGE = "camera.maxEdge"

    /** A file name without path separators or control characters. */
    fun safeName(name: String?, fallback: String): String {
      val clean = (name ?: "").replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").trim().take(120)
      return if (clean.isBlank() || clean == "." || clean == "..") fallback else clean
    }

    /** A plain type/subtype media type, or application/octet-stream. */
    fun plainMime(mime: String?): String =
      if (mime != null && Regex("^[a-z]+/[a-z0-9.+-]+$").matches(mime)) mime else "application/octet-stream"

    // Two image types share the "image" wildcard; mixed kinds get the any-type wildcard.
    fun commonMime(mimes: List<String>): String {
      val tops = mimes.map { it.substringBefore('/') }.distinct()
      return if (tops.size == 1) "${tops[0]}/*" else "*/*"
    }

    fun pruneOlderThan(dir: File, ageMs: Long, keep: String? = null) {
      val cutoff = System.currentTimeMillis() - ageMs
      dir.listFiles()?.forEach { f ->
        if (f.name != keep && f.lastModified() < cutoff) f.deleteRecursively()
      }
    }
  }
}

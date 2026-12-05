package com.ghosttekz.ocudraw.community

// DocumentStore (AtomicReplace) over the Storage Access Framework: a
// document's details and folder, and creating, renaming and deleting files
// in that folder, through the tree grant of the set folder it was opened
// from.

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream

class SafDocumentStore(private val context: Context) : DocumentStore {
  private val resolver get() = context.contentResolver

  override fun isTreeDocument(uri: String): Boolean {
    val u = Uri.parse(uri)
    return DocumentsContract.isTreeUri(u) && DocumentsContract.isDocumentUri(context, u)
  }

  override fun onLocalStorage(uri: String): Boolean = Uri.parse(uri).authority == LOCAL_STORAGE

  override fun canWrite(uri: String): Boolean =
    context.checkUriPermission(Uri.parse(uri), Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_WRITE_URI_PERMISSION) ==
      PackageManager.PERMISSION_GRANTED

  override fun documentId(uri: String): String = DocumentsContract.getDocumentId(Uri.parse(uri))

  override fun info(uri: String): DocInfo? {
    val u = Uri.parse(uri)
    return resolver.query(u, COLUMNS, null, null, null)?.use { c ->
      if (!c.moveToFirst()) return@use null
      val flags = if (c.isNull(3)) 0 else c.getInt(3)
      val mime = c.getString(5) ?: ""
      DocInfo(
        uri = uri,
        id = c.getString(0) ?: return@use null,
        name = c.getString(1) ?: "",
        size = if (c.isNull(2)) -1L else c.getLong(2),
        modified = if (c.isNull(4)) 0L else c.getLong(4),
        isDir = mime == Document.MIME_TYPE_DIR,
        canWrite = flags and Document.FLAG_SUPPORTS_WRITE != 0,
        canRename = flags and Document.FLAG_SUPPORTS_RENAME != 0,
        canDelete = flags and Document.FLAG_SUPPORTS_DELETE != 0,
        canCreate = flags and Document.FLAG_DIR_SUPPORTS_CREATE != 0,
      )
    }
  }

  override fun parent(uri: String): String? {
    val u = Uri.parse(uri)
    val path = DocumentsContract.findDocumentPath(resolver, u)?.path ?: return null
    if (path.size < 2 || path.last() != documentId(uri)) return null
    return DocumentsContract.buildDocumentUriUsingTree(u, path[path.size - 2]).toString()
  }

  override fun child(parent: String, name: String): String? {
    val p = Uri.parse(parent)
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(p, DocumentsContract.getDocumentId(p))
    // No listing at all is an error; a listing without the name is "no such
    // child" (null), which is what a save finds for its temporary names.
    val listing = resolver.query(children, arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME), null, null, null)
      ?: throw FileNotFoundException("the folder could not be listed")
    return listing.use { c ->
      var found: String? = null
      while (found == null && c.moveToNext()) {
        if (c.getString(1) == name) {
          val id = c.getString(0) ?: continue
          found = DocumentsContract.buildDocumentUriUsingTree(p, id).toString()
        }
      }
      found
    }
  }

  override fun create(parent: String, mime: String, name: String): String =
    DocumentsContract.createDocument(resolver, Uri.parse(parent), mime, name)?.toString()
      ?: throw IllegalStateException("the folder did not take a new file")

  override fun rename(uri: String, name: String): String =
    DocumentsContract.renameDocument(resolver, Uri.parse(uri), name)?.toString()
      ?: throw IllegalStateException("the document could not be renamed")

  override fun delete(uri: String) {
    if (!DocumentsContract.deleteDocument(resolver, Uri.parse(uri))) throw IllegalStateException("the file could not be deleted")
  }

  override fun write(uri: String, from: File) {
    val pfd = resolver.openFileDescriptor(Uri.parse(uri), "w") ?: throw IllegalStateException("the new file cannot be written")
    pfd.use { d ->
      FileOutputStream(d.fileDescriptor).use { out ->
        from.inputStream().use { it.copyTo(out, 256 * 1024) }
        out.flush()
        out.fd.sync()
      }
    }
  }

  override fun digest(uri: String): Pair<Long, Long> =
    ReplaceJournal.digest(resolver.openInputStream(Uri.parse(uri)) ?: throw FileNotFoundException("the file could not be read"))

  companion object {
    /** The provider of the tablet's own storage: internal, SD cards and USB sticks. */
    const val LOCAL_STORAGE = "com.android.externalstorage.documents"

    private val COLUMNS = arrayOf(
      Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_SIZE,
      Document.COLUMN_FLAGS, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_MIME_TYPE,
    )
  }
}

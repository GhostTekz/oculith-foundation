package com.ghosttekz.ocudraw.community

// A version an interrupted save keeps is handed to the share sheet through
// the app's FileProvider, which serves only the folders that
// res/xml/file_paths.xml names. The roots are resolved here the way the
// FileProvider resolves them: the base folder plus the path, made canonical,
// and for a file the longest root that holds it.

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import java.nio.file.Files
import javax.xml.parsers.DocumentBuilderFactory

class SharedFileRootsTest {
  // An app's data folder: files/, cache/ and no_backup/ side by side.
  private val data: File = Files.createTempDirectory("appdata").toFile().apply { deleteOnExit() }
  private val filesDir = File(data, "files").apply { mkdirs() }
  private val cacheDir = File(data, "cache").apply { mkdirs() }
  private val noBackupDir = File(data, "no_backup")
  private val keepDir = File(noBackupDir, ReplaceJournal.KEEP_FOLDER)

  private fun pathsFile(): File = listOf("src/main/res/xml/file_paths.xml", "app/src/main/res/xml/file_paths.xml")
    .map { File(it) }.first { it.isFile }

  private fun roots(): Map<String, File> {
    val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(pathsFile())
    val nodes = doc.documentElement.childNodes
    val out = LinkedHashMap<String, File>()
    for (i in 0 until nodes.length) {
      val e = nodes.item(i) as? Element ?: continue
      val base = when (e.tagName) {
        "files-path" -> filesDir
        "cache-path" -> cacheDir
        else -> null // shared storage: not the app's own data
      } ?: continue
      out[e.getAttribute("name")] = File(base, e.getAttribute("path")).canonicalFile
    }
    return out
  }

  /** The name of the root the FileProvider would serve `file` from, or null (it throws). */
  private fun rootOf(file: File): String? {
    val path = file.canonicalPath
    return roots().filter { path == it.value.path || path.startsWith(it.value.path + "/") }
      .maxByOrNull { it.value.path.length }?.key
  }

  @Test
  fun aVersionKeptByAnInterruptedSaveCanBeHandedToTheShareSheet() {
    assertEquals("saved", rootOf(File(keepDir, "read-8839900881075600905.pdf")))
  }

  @Test
  fun theRootIsTheJournalFolderAlsoBeforeItExists() {
    assertEquals(keepDir.canonicalFile, roots()["saved"])
    keepDir.mkdirs()
    assertEquals(keepDir.canonicalFile, roots()["saved"])
  }

  @Test
  fun nothingElseInTheNoBackupFilesIsServed() {
    assertNull(rootOf(File(noBackupDir, "other/secret.bin")))
    assertNull(rootOf(File(noBackupDir, "save-journal-old/read-1.pdf")))
    assertNull(rootOf(File(filesDir, "settings.json")))
  }

  @Test
  fun theOtherFoldersAreServedAsBefore() {
    assertEquals("opened", rootOf(File(filesDir, "opened/set.pdf")))
    assertEquals("camera", rootOf(File(cacheDir, "camera/photo.jpg")))
    assertEquals("share", rootOf(File(cacheDir, "share/1234/E-set.pdf")))
    assertEquals("my_cache_images", rootOf(File(cacheDir, "read-1.pdf")))
  }
}

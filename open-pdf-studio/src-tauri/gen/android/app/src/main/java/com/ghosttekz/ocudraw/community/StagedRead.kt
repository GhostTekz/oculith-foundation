package com.ghosttekz.ocudraw.community

import java.io.File
import java.io.InputStream
import java.util.zip.CRC32
import java.util.zip.CheckedInputStream

// One version of an open document. Moving it to the save journal changes
// its location only. Copying from the provider again must recover the same
// bytes, since several readers may still hold pages from this version.
data class StagedRead(val file: File, val size: Long, val crc: Long) {
  companion object {
    /** Takes ownership of the input. Compute the checksum during the existing copy. */
    fun stage(file: File, input: InputStream, checksum: CRC32 = CRC32()): StagedRead {
      val size = CheckedInputStream(input, checksum).use { source ->
        file.outputStream().use { out -> source.copyTo(out, 256 * 1024) }
      }
      check(file.length() == size) { "the staged document could not be copied" }
      return StagedRead(file, size, checksum.value)
    }
  }

  /** Continue the running checksum when the page sends the appended bytes. */
  fun copyForAppend(output: File): CRC32 {
    val checksum = CRC32()
    val base = stage(output, file.inputStream(), checksum)
    check(base.size == size && base.crc == crc) { "The working copy changed. Reopen the document before saving." }
    return checksum
  }

  /** Check before publishing the file name shared by the page and the rendering worker. */
  fun restage(input: InputStream) {
    val part = File(file.parentFile, "part-${file.name}")
    try {
      val copy = stage(part, input)
      check(copy.size == size && copy.crc == crc) { "the document has changed since it was opened" }
      check(part.renameTo(file)) { "the staged copy could not be put in place" }
    } finally {
      part.delete()
    }
  }
}

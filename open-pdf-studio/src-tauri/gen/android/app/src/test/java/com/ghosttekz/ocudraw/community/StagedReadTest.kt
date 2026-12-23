package com.ghosttekz.ocudraw.community

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files

class StagedReadTest {
  private val dir = Files.createTempDirectory("staged").toFile().apply { deleteOnExit() }
  private val file = File(dir, "read-1.pdf").apply { deleteOnExit() }
  private val original = ByteArray(600_000) { (it * 7).toByte() }
  private val opened = StagedRead.stage(file, original.inputStream())

  @Test
  fun aDifferentVersionNeverBecomesVisibleToOtherReaders() {
    file.delete()
    val changed = original.copyOf().apply { this[139_002]++ }
    for (replacement in listOf(original.copyOf(original.size - 1), original + 1.toByte(), changed)) {
      assertThrows(IllegalStateException::class.java) { opened.restage(replacement.inputStream()) }
      assertFalse("the old address must still be missing on the next read", file.exists())
      assertEquals(0, dir.listFiles()!!.size)
    }
    opened.restage(original.inputStream())
    assertArrayEquals(original, file.readBytes())
  }

  @Test
  fun anInterruptedProviderReadClosesTheStreamAndLeavesNoPartialFile() {
    file.delete()
    val input = object : InputStream() {
      var count = 0
      var closed = false
      override fun read(): Int {
        if (count++ > 1024) throw IOException("provider disconnected")
        return 7
      }
      override fun close() { closed = true }
    }
    assertThrows(IOException::class.java) { opened.restage(input) }
    assertTrue(input.closed)
    assertEquals(0, dir.listFiles()!!.size)
  }

  @Test
  fun theSavedGenerationCanBeRebuiltOnlyFromTheUpdatedDocument() {
    val output = File(dir, "read-2.pdf").apply { deleteOnExit() }
    val crc = opened.copyForAppend(output)
    val tail = byteArrayOf(3, 9, 4)
    output.appendBytes(tail)
    crc.update(tail)
    val saved = StagedRead(output, output.length(), crc.value)
    output.delete()
    assertThrows(IllegalStateException::class.java) { saved.restage(original.inputStream()) }
    saved.restage((original + tail).inputStream())
    assertArrayEquals(original + tail, output.readBytes())
  }

  @Test
  fun aChangedWorkingCopyCannotBecomeTheBaseOfAnAppend() {
    val output = File(dir, "read-3.pdf").apply { deleteOnExit() }
    file.writeBytes(original.copyOf().apply { this[77]++ })
    assertThrows(IllegalStateException::class.java) { opened.copyForAppend(output) }
  }
}

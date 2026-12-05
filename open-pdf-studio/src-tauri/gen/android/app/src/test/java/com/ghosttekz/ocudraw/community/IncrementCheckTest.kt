package com.ghosttekz.ocudraw.community

// IncrementCheck on files shaped like the editor's appended saves (a
// classic table and an uncompressed cross-reference stream), and on the ways
// a broken append would differ. INCREMENT_CHECK_FILES (a folder) adds real
// saves: each <name>.pdf with a <name>.json {"base", "startxref", "objects",
// "freed"} as the page reported it.

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

class IncrementCheckTest {
  private val base = buildString {
    append("%PDF-1.7\n")
    val o1 = length
    append("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
    val o2 = length
    append("2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\n")
    val x = length
    append("xref\n0 3\n0000000000 65535 f\r\n")
    append(String.format("%010d 00000 n\r\n", o1))
    append(String.format("%010d 00000 n\r\n", o2))
    append("trailer\n<< /Size 3 /Root 1 0 R /ID [<00ff> <00ff>] >>\nstartxref\n$x\n%%EOF\n")
  }
  private val baseStartxref = base.substring(base.lastIndexOf("startxref") + 10).trim().removeSuffix("%%EOF").trim().toLong()

  /** The base plus one update in table form: object 3 new, object 2 freed. */
  private fun tableUpdate(prev: Long = baseStartxref, offsetShift: Int = 0, kind3: String = "n"): String {
    val sb = StringBuilder(base)
    val o3 = sb.length
    sb.append("3 0 obj\n<< /Type /Annot /Subtype /Square /Rect [0 0 10 10] /Contents (a \\) b) >>\nendobj\n")
    val x = sb.length
    sb.append("xref\n2 2\n0000000000 00001 f\r\n")
    sb.append(String.format("%010d 00000 $kind3\r\n", o3 + offsetShift))
    sb.append("trailer\n<< /Size 4 /Root 1 0 R /ID [<00ff> <abcd>] /Prev $prev /OPS_IncrementalBase ${base.length} >>\nstartxref\n$x\n%%EOF\n")
    return sb.toString()
  }

  /** The base plus one update in cross-reference stream form, as buildIncrement writes it. */
  private fun streamUpdate(filter: String = "", ownOffsetShift: Int = 0): ByteArray {
    val head = StringBuilder(base)
    val o3 = head.length
    head.append("3 0 obj\n<< /Type /Annot /Subtype /Square /Rect [0 0 10 10] >>\nendobj\n")
    val x = head.length
    val rows = listOf(Triple(0, 0L, 1), Triple(1, o3.toLong(), 0), Triple(1, (x + ownOffsetShift).toLong(), 0))
    val data = java.io.ByteArrayOutputStream()
    for ((t, off, gen) in rows) {
      data.write(t)
      for (k in 3 downTo 0) data.write(((off shr (8 * k)) and 0xff).toInt())
      data.write(gen shr 8); data.write(gen and 0xff)
    }
    val bytes = data.toByteArray()
    head.append("4 0 obj\n<< /Type /XRef /Size 5 /W [1 4 2] /Index [2 3] /Root 1 0 R /Prev $baseStartxref$filter /Length ${bytes.size} >>\nstream\n")
    val out = java.io.ByteArrayOutputStream()
    out.write(head.toString().toByteArray(Charsets.ISO_8859_1))
    out.write(bytes)
    out.write("\nendstream\nendobj\nstartxref\n$x\n%%EOF\n".toByteArray(Charsets.ISO_8859_1))
    return out.toByteArray()
  }

  private fun file(content: ByteArray): File = File.createTempFile("increment-", ".pdf").apply {
    deleteOnExit()
    writeBytes(content)
  }

  private fun file(content: String) = file(content.toByteArray(Charsets.ISO_8859_1))

  private fun refused(f: File, written: Int = 1, freed: Int = 1, prev: Long = baseStartxref, why: String) {
    try {
      IncrementCheck.check(f, base.length.toLong(), prev, written, freed)
      fail("accepted: $why")
    } catch (e: IncrementCheck.Failed) {
      // expected
    }
  }

  @Test
  fun aTableUpdateChecksOut() {
    val r = IncrementCheck.check(file(tableUpdate()), base.length.toLong(), baseStartxref, 1, 1)
    assertEquals(1, r.written)
    assertEquals(1, r.freed)
    assertTrue(!r.stream)
  }

  @Test
  fun aStreamUpdateChecksOut() {
    val r = IncrementCheck.check(file(streamUpdate()), base.length.toLong(), baseStartxref, 1, 1)
    assertEquals(1, r.written)
    assertEquals(1, r.freed)
    assertTrue(r.stream)
  }

  @Test
  fun brokenUpdatesAreRefused() {
    refused(file(tableUpdate(prev = 9)), why = "a /Prev that is not the source's startxref")
    refused(file(tableUpdate(offsetShift = 3)), why = "an object off its offset")
    refused(file(tableUpdate()), written = 2, why = "another count of written objects")
    refused(file(tableUpdate()), freed = 0, why = "another count of freed objects")
    refused(file(base), why = "nothing appended")
    refused(file(tableUpdate().removeSuffix("%%EOF\n")), why = "no %%EOF")
    refused(file(streamUpdate(filter = " /Filter /FlateDecode")), why = "a compressed new stream")
    refused(file(streamUpdate(ownOffsetShift = 1)), why = "a wrong entry for the stream itself")
    val truncated = tableUpdate()
    refused(file(truncated.substring(0, truncated.length - 60) + "startxref\n${truncated.length + 100}\n%%EOF\n"),
      why = "a startxref past the end")
  }

  @Test
  fun realSavesCheckOut() {
    val dir = System.getenv("INCREMENT_CHECK_FILES") ?: return
    val files = File(dir).listFiles { f -> f.name.endsWith(".pdf") }.orEmpty()
    assertTrue("no saves in $dir", files.isNotEmpty())
    for (f in files) {
      val meta = File(f.path.removeSuffix(".pdf") + ".json").readText()
      fun num(key: String) = Regex("\"$key\"\\s*:\\s*(\\d+)").find(meta)!!.groupValues[1].toLong()
      val r = IncrementCheck.check(f, num("base"), num("startxref"), num("objects").toInt(), num("freed").toInt())
      println("${f.name}: ${r.written} written, ${r.freed} freed, ${if (r.stream) "stream" else "table"}")
    }
  }
}

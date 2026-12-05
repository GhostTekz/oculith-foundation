package com.ghosttekz.ocudraw.community

// A check of a file that a save by range wrote (DocumentPlugin.appendCommit):
// the first `base` bytes are the document as it was, and what follows is one
// incremental update (PDF 32000-1, 7.5.6) as the editor writes it. Read
// independently of the page that wrote it, with bounded buffers:
// - the last startxref points into the appended bytes, followed by %%EOF;
// - the cross-reference section there (a classic table, or an uncompressed
//   cross-reference stream) parses, and its /Prev is the source's last
//   startxref, with a /Root reference and a /Size past every entry;
// - every in-use entry points into the appended bytes at "N G obj" of its
//   own number and generation; the counts of written and freed objects are
//   the ones the page reported.
// Plain JVM code (no Android classes), so it runs in the unit tests.

import java.io.File
import java.io.RandomAccessFile

class IncrementCheck {
  class Failed(message: String) : Exception(message)

  data class Result(val startxref: Long, val written: Int, val freed: Int, val stream: Boolean)

  companion object {
    /** The largest appended section read (the editor's sections are small). */
    const val MAX_SECTION = 64L * 1024 * 1024

    fun check(file: File, base: Long, prevStartxref: Long, written: Int, freed: Int): Result {
      RandomAccessFile(file, "r").use { raf ->
        val length = raf.length()
        if (base <= 0 || length <= base) throw Failed("nothing was appended")
        val tailStart = maxOf(base, length - 2048)
        val tail = read(raf, tailStart, (length - tailStart).toInt())
        val text = String(tail, Charsets.ISO_8859_1)
        val at = text.lastIndexOf("startxref")
        if (at < 0) throw Failed("no startxref in the appended bytes")
        val lex = Lexer(tail, at + 9)
        val startxref = lex.number() ?: throw Failed("startxref has no offset")
        if (text.indexOf("%%EOF", lex.pos) < 0) throw Failed("no %%EOF after the last startxref")
        if (startxref < base || startxref >= length) throw Failed("startxref $startxref is not in the appended bytes")
        val sectionLength = minOf(length - startxref, MAX_SECTION).toInt()
        val section = read(raf, startxref, sectionLength)
        val result = if (String(section, 0, minOf(4, section.size), Charsets.ISO_8859_1) == "xref") {
          table(raf, section, startxref, base, prevStartxref)
        } else {
          stream(raf, section, startxref, base, prevStartxref)
        }
        if (result.written != written) throw Failed("${result.written} objects written, ${written} expected")
        if (result.freed != freed) throw Failed("${result.freed} objects freed, ${freed} expected")
        return result
      }
    }

    private fun read(raf: RandomAccessFile, offset: Long, length: Int): ByteArray {
      val buf = ByteArray(length)
      raf.seek(offset)
      raf.readFully(buf)
      return buf
    }

    /** "N G obj" at `offset`, with this number and generation. */
    private fun objectAt(raf: RandomAccessFile, offset: Long, base: Long, n: Long, g: Long) {
      if (offset < base) throw Failed("object $n points before the appended bytes")
      val window = read(raf, offset, minOf(64L, raf.length() - offset).toInt())
      val lex = Lexer(window, 0)
      val num = lex.number()
      val gen = lex.number()
      if (num != n || gen != g || !lex.keyword("obj")) throw Failed("object $n $g is not at its offset $offset")
    }

    private fun trailerChecks(dict: Map<String, Any>, prevStartxref: Long, largest: Long) {
      val prev = dict["Prev"] as? Long ?: throw Failed("the new section has no /Prev")
      if (prev != prevStartxref) throw Failed("/Prev $prev is not the source's startxref $prevStartxref")
      if (dict["Root"] !is Ref) throw Failed("the new section has no /Root")
      val size = dict["Size"] as? Long ?: throw Failed("the new section has no /Size")
      if (size <= largest) throw Failed("/Size $size does not cover object $largest")
    }

    private fun table(raf: RandomAccessFile, b: ByteArray, at: Long, base: Long, prevStartxref: Long): Result {
      val lex = Lexer(b, 4)
      var written = 0
      var freed = 0
      var largest = 0L
      while (true) {
        lex.skip()
        if (lex.keyword("trailer")) break
        val start = lex.number() ?: throw Failed("bad cross-reference subsection")
        val count = lex.number() ?: throw Failed("bad cross-reference subsection")
        for (k in 0L until count) {
          val offset = lex.number() ?: throw Failed("bad cross-reference entry")
          val gen = lex.number() ?: throw Failed("bad cross-reference entry")
          lex.skip()
          val kind = lex.byte()
          val n = start + k
          largest = maxOf(largest, n)
          when (kind) {
            'n'.code -> {
              if (offset >= at) throw Failed("object $n points past its section")
              objectAt(raf, offset, base, n, gen); written++
            }
            'f'.code -> freed++
            else -> throw Failed("bad cross-reference entry kind")
          }
        }
      }
      @Suppress("UNCHECKED_CAST")
      val dict = lex.value() as? Map<String, Any> ?: throw Failed("the trailer is not a dictionary")
      if (dict.containsKey("XRefStm")) throw Failed("the new section points at a cross-reference stream")
      trailerChecks(dict, prevStartxref, largest)
      return Result(at, written, freed, false)
    }

    private fun stream(raf: RandomAccessFile, b: ByteArray, at: Long, base: Long, prevStartxref: Long): Result {
      val lex = Lexer(b, 0)
      val own = lex.number() ?: throw Failed("no cross-reference section at startxref")
      val ownGen = lex.number() ?: throw Failed("no cross-reference section at startxref")
      if (!lex.keyword("obj")) throw Failed("no cross-reference section at startxref")
      @Suppress("UNCHECKED_CAST")
      val dict = lex.value() as? Map<String, Any> ?: throw Failed("the cross-reference stream has no dictionary")
      if (dict["Type"] != Name("XRef")) throw Failed("the object at startxref is not a cross-reference stream")
      if (dict.containsKey("Filter")) throw Failed("the new cross-reference stream is compressed")
      val w = (dict["W"] as? List<*>)?.map { it as? Long ?: -1L } ?: throw Failed("no /W")
      if (w.size != 3 || w.any { it < 0 || it > 8 }) throw Failed("bad /W")
      val size = dict["Size"] as? Long ?: throw Failed("no /Size")
      val index = (dict["Index"] as? List<*>)?.map { it as? Long ?: -1L } ?: listOf(0L, size)
      if (index.size % 2 != 0 || index.any { it < 0 }) throw Failed("bad /Index")
      val length = dict["Length"] as? Long ?: throw Failed("the cross-reference stream has no direct /Length")
      lex.skip()
      if (!lex.keyword("stream")) throw Failed("no stream data")
      if (lex.pos < b.size && b[lex.pos] == '\r'.code.toByte()) lex.pos++
      if (lex.pos < b.size && b[lex.pos] == '\n'.code.toByte()) lex.pos++
      val row = (w[0] + w[1] + w[2]).toInt()
      var rows = 0L
      for (i in 1 until index.size step 2) rows += index[i]
      if (rows * row != length || lex.pos + length > b.size) throw Failed("the cross-reference stream has the wrong length")
      var p = lex.pos
      fun field(width: Long, default: Long): Long {
        if (width == 0L) return default
        var v = 0L
        for (k in 0 until width.toInt()) v = (v shl 8) or (b[p + k].toLong() and 0xff)
        p += width.toInt()
        return v
      }
      var written = 0
      var freed = 0
      var largest = 0L
      var sawOwn = false
      for (s in index.indices step 2) {
        for (k in 0L until index[s + 1]) {
          val n = index[s] + k
          val type = field(w[0], 1)
          val f2 = field(w[1], 0)
          val f3 = field(w[2], 0)
          largest = maxOf(largest, n)
          when (type) {
            1L -> {
              if (n == own) {
                if (f2 != at || f3 != ownGen) throw Failed("the cross-reference stream's own entry is wrong")
                sawOwn = true
              } else {
                if (f2 >= at) throw Failed("object $n points past its section")
                objectAt(raf, f2, base, n, f3); written++
              }
            }
            0L -> freed++
            else -> throw Failed("the new section holds compressed objects")
          }
        }
      }
      if (!sawOwn) throw Failed("the cross-reference stream does not list itself")
      trailerChecks(dict, prevStartxref, largest)
      return Result(at, written, freed, true)
    }
  }

  data class Name(val name: String)
  data class Ref(val n: Long, val g: Long)

  /** A PDF value reader for dictionaries, arrays, numbers, names and references. */
  class Lexer(private val b: ByteArray, var pos: Int) {
    private fun ws(c: Int) = c == 0x20 || c == 0x0a || c == 0x0d || c == 0x09 || c == 0x0c || c == 0x00
    private fun delim(c: Int) = c == '('.code || c == ')'.code || c == '<'.code || c == '>'.code ||
      c == '['.code || c == ']'.code || c == '{'.code || c == '}'.code || c == '/'.code || c == '%'.code

    private fun at(i: Int) = if (i < b.size) b[i].toInt() and 0xff else -1

    fun skip() {
      while (pos < b.size) {
        val c = at(pos)
        if (ws(c)) pos++
        else if (c == '%'.code) { while (pos < b.size && at(pos) != 0x0a && at(pos) != 0x0d) pos++ }
        else break
      }
    }

    fun byte(): Int {
      if (pos >= b.size) throw Failed("the section ends early")
      return at(pos++)
    }

    fun keyword(word: String): Boolean {
      skip()
      if (pos + word.length > b.size) return false
      for (i in word.indices) if (at(pos + i) != word[i].code) return false
      val after = at(pos + word.length)
      if (after != -1 && !ws(after) && !delim(after)) return false
      pos += word.length
      return true
    }

    fun number(): Long? {
      skip()
      val start = pos
      while (pos < b.size && at(pos) in '0'.code..'9'.code) pos++
      if (pos == start || pos - start > 18) { pos = start; return null }
      return String(b, start, pos - start, Charsets.ISO_8859_1).toLong()
    }

    private fun token(): String {
      val start = pos
      while (pos < b.size && !ws(at(pos)) && !delim(at(pos))) pos++
      return String(b, start, pos - start, Charsets.ISO_8859_1)
    }

    fun value(depth: Int = 0): Any? {
      if (depth > 32) throw Failed("nested too deep")
      skip()
      if (pos >= b.size) throw Failed("the section ends early")
      val c = at(pos)
      if (c == '<'.code && at(pos + 1) == '<'.code) {
        pos += 2
        val map = LinkedHashMap<String, Any>()
        while (true) {
          skip()
          if (at(pos) == '>'.code && at(pos + 1) == '>'.code) { pos += 2; return map }
          if (at(pos) != '/'.code) throw Failed("a dictionary key was expected")
          pos++
          val key = token()
          val v = value(depth + 1)
          if (v != null) map[key] = v
        }
      }
      if (c == '['.code) {
        pos++
        val list = ArrayList<Any?>()
        while (true) {
          skip()
          if (at(pos) == ']'.code) { pos++; return list }
          list.add(value(depth + 1))
        }
      }
      if (c == '('.code) {
        var open = 0
        do {
          val d = byte()
          if (d == '\\'.code) { byte(); continue }
          if (d == '('.code) open++
          if (d == ')'.code) open--
        } while (open > 0)
        return "string"
      }
      if (c == '<'.code) {
        while (byte() != '>'.code) { /* hex string */ }
        return "string"
      }
      if (c == '/'.code) { pos++; return Name(token()) }
      val save = pos
      val n = number()
      if (n != null) {
        val afterN = pos
        val g = number()
        if (g != null && keyword("R")) return Ref(n, g)
        pos = afterN
        if (at(pos) == '.'.code) { pos++; token() }
        return n
      }
      pos = save
      val word = token()
      if (word.isEmpty()) throw Failed("unexpected byte $c")
      return if (word.startsWith("-") || word.startsWith("+") || word.startsWith(".")) word else Name(word)
    }
  }
}

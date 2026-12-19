package com.ghosttekz.ocudraw.community

// Whether a document still holds what the app last read from it or wrote to
// it, asked just before a save replaces it (DocumentPlugin.writeCommit and
// appendCommit). Another app, or a colleague through a synced folder, may
// have saved the document meanwhile; a save over that would destroy their
// work, so it is refused with CHANGED and the document left as it is.
//
// Compared: the length, and the SHA-256 of the first HEAD_BYTES, of the last
// TAIL_BYTES and of the blocks between (probeBlocks); the same as on a
// computer (js/pdf/disk-identity.js, atomic_file.rs). About 130 KB is read,
// whatever the document's size. A document's modification time is not used:
// many providers give none, and a syncing provider moves it without a change
// of content.
//
// A provider gives what it can: one with no length is compared by its first
// bytes alone; one whose document cannot be read at a position (a stream, not
// a file) by its length and its first bytes. What a provider does not give
// counts as unchanged, as before this check existed. Not caught on any
// provider: a change of the same length outside the two ends and the blocks.
// Plain JVM code (no Android classes), so it runs in the unit tests.

import java.io.File
import java.io.RandomAccessFile
import java.security.MessageDigest

object SourceIdentity {
  /** The start of the refusal; `missing` or `content` follows it. */
  const val CHANGED = "changed-on-disk"
  const val HEAD_BYTES = 1024
  const val TAIL_BYTES = 65536
  const val PROBE_BLOCKS = 16
  const val PROBE_BLOCK_BYTES = 4096

  /** A length and three digests, each as 64 lower-case hex digits. */
  class Expected(val size: Long, val head: String, val tail: String, val probe: String)

  /** The document as a provider gives it. */
  interface Source {
    /** Its length, or -1 when the provider gives none. */
    val size: Long
    /** Up to `length` bytes at `position` (fewer at the end), or null when it cannot be read there. */
    fun read(position: Long, length: Int): ByteArray?
  }

  /**
   * Where the blocks between the two ends lie in a document of `length`
   * bytes, as (offset, size): nothing when the two ends cover it; the whole
   * middle when it is at most 16 blocks long; else 16 blocks whose starts are
   * spread evenly from the end of the head to one block before the tail.
   */
  fun probeBlocks(length: Long): List<Pair<Long, Int>> {
    val middle = length - HEAD_BYTES - TAIL_BYTES
    if (middle <= 0) return emptyList()
    if (middle <= PROBE_BLOCKS.toLong() * PROBE_BLOCK_BYTES) return listOf(Pair(HEAD_BYTES.toLong(), middle.toInt()))
    return (0 until PROBE_BLOCKS).map { i ->
      // Exact for any length a document can have: i < 16, middle < 2^59.
      Pair(HEAD_BYTES + i.toLong() * (middle - PROBE_BLOCK_BYTES) / (PROBE_BLOCKS - 1), PROBE_BLOCK_BYTES)
    }
  }

  private fun hex(digest: MessageDigest): String = digest.digest().joinToString("") { "%02x".format(it) }

  private fun sha256() = MessageDigest.getInstance("SHA-256")

  /** The digests of the head, the tail and the blocks of a document of `size` bytes read through `read`; null for a part that cannot be read. */
  private fun digests(size: Long, read: (Long, Int) -> ByteArray?): Triple<String?, String?, String?> {
    val headLength = minOf(HEAD_BYTES.toLong(), size).toInt()
    val tailLength = minOf(TAIL_BYTES.toLong(), size).toInt()
    val head = read(0, headLength)?.let { hex(sha256().apply { update(it) }) }
    val tail = read(size - tailLength, tailLength)?.let { hex(sha256().apply { update(it) }) }
    val probe = sha256()
    var whole = true
    for ((offset, length) in probeBlocks(size)) {
      val block = read(offset, length)
      if (block == null) { whole = false; break }
      probe.update(block)
    }
    return Triple(head, tail, if (whole) hex(probe) else null)
  }

  /** The identity of a staged copy of the document. */
  fun of(file: File): Expected = RandomAccessFile(file, "r").use { raf ->
    val size = raf.length()
    val (head, tail, probe) = digests(size) { position, length ->
      ByteArray(length).also { raf.seek(position); raf.readFully(it) }
    }
    Expected(size, head!!, tail!!, probe!!)
  }

  /** How `source` differs from `expected` ("content"), or null when it does not as far as can be told. */
  fun differs(expected: Expected, source: Source): String? {
    val size = source.size
    if (size >= 0 && size != expected.size) return "content"
    if (size < 0) {
      // No length: only the first bytes can be found.
      val head = source.read(0, minOf(HEAD_BYTES.toLong(), expected.size).toInt()) ?: return null
      return if (hex(sha256().apply { update(head) }) != expected.head) "content" else null
    }
    val (head, tail, probe) = digests(size) { position, length -> if (length == 0) ByteArray(0) else source.read(position, length) }
    if (head != null && head != expected.head) return "content"
    if (tail != null && tail != expected.tail) return "content"
    if (probe != null && probe != expected.probe) return "content"
    return null
  }
}

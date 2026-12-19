package com.ghosttekz.ocudraw.community

// SourceIdentity: a document changed by another app since it was read is
// told from one that was not, by its length and the digests of its first
// bytes, its last bytes and the blocks between.

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

class SourceIdentityTest {
  private fun bytes(size: Int, seed: Int = 7) = ByteArray(size) { ((it * 31 + seed) % 251).toByte() }

  private fun staged(content: ByteArray): File =
    File.createTempFile("identity-", ".pdf").apply { deleteOnExit(); writeBytes(content) }

  private fun sha(content: ByteArray) =
    MessageDigest.getInstance("SHA-256").digest(content).joinToString("") { "%02x".format(it) }

  private fun flip(content: ByteArray, at: Int) = content.copyOf().also { it[at] = (it[at] + 1).toByte() }

  /** A provider's document over `content`; `given` and `seekable` as the provider gives them. */
  private fun source(content: ByteArray, given: Long = content.size.toLong(), seekable: Boolean = true) =
    object : SourceIdentity.Source {
      override val size: Long = given
      override fun read(position: Long, length: Int): ByteArray? {
        if (!seekable && position != 0L) return null
        if (position < 0 || position > content.size) return ByteArray(0)
        return content.copyOfRange(position.toInt(), minOf(content.size.toLong(), position + length).toInt())
      }
    }

  @Test
  fun theBlocksFollowTheSharedRule() {
    // The same values as js/pdf/disk-identity.js and atomic_file.rs.
    assertTrue(SourceIdentity.probeBlocks(0).isEmpty())
    assertTrue(SourceIdentity.probeBlocks(66_560).isEmpty())
    assertEquals(listOf(Pair(1024L, 1)), SourceIdentity.probeBlocks(66_561))
    assertEquals(listOf(Pair(1024L, 65_536)), SourceIdentity.probeBlocks(66_560L + 65_536))
    val set = SourceIdentity.probeBlocks(1_000_000_000)
    assertEquals(16, set.size)
    assertEquals(Pair(1024L, 4096), set[0])
    assertEquals(Pair(66_662_980L, 4096), set[1])
    assertEquals(Pair(999_930_368L, 4096), set[15])
  }

  @Test
  fun theIdentityOfAStagedCopyIsItsLengthAndThreeDigests() {
    val content = bytes(300_000)
    val id = SourceIdentity.of(staged(content))
    assertEquals(300_000L, id.size)
    assertEquals(sha(content.copyOfRange(0, 1024)), id.head)
    assertEquals(sha(content.copyOfRange(300_000 - 65536, 300_000)), id.tail)
    val blocks = SourceIdentity.probeBlocks(300_000).map { (at, n) -> content.copyOfRange(at.toInt(), at.toInt() + n) }
    assertEquals(sha(blocks.reduce { a, b -> a + b }), id.probe)
    // Shorter than a sample: the whole document twice, nothing between; and an empty one.
    val small = SourceIdentity.of(staged(bytes(300)))
    assertEquals(sha(bytes(300)), small.head)
    assertEquals(sha(bytes(300)), small.tail)
    assertEquals(sha(ByteArray(0)), small.probe)
    assertEquals(sha(ByteArray(0)), SourceIdentity.of(staged(ByteArray(0))).head)
  }

  @Test
  fun anUnchangedDocumentPasses() {
    for (size in intArrayOf(0, 300, 1024, 66_560, 66_561, 140_000, 300_000)) {
      val content = bytes(size)
      assertNull("$size bytes", SourceIdentity.differs(SourceIdentity.of(staged(content)), source(content)))
    }
  }

  @Test
  fun aChangedDocumentIsRefused() {
    val opened = bytes(300_000)
    val id = SourceIdentity.of(staged(opened))
    val inBlock = SourceIdentity.probeBlocks(300_000)[5].first.toInt() + 100
    val cases = listOf(
      "larger" to opened + bytes(500, seed = 3),
      "smaller" to opened.copyOf(250_000),
      "same size, other end" to flip(opened, 299_990),
      "same size, other start" to flip(opened, 10),
      "same size, other bytes in a block between" to flip(opened, inBlock),
    )
    for ((name, theirs) in cases) assertEquals(name, "content", SourceIdentity.differs(id, source(theirs)))
  }

  @Test
  fun aProviderThatGivesLessIsComparedByWhatItGives() {
    val opened = bytes(300_000)
    val id = SourceIdentity.of(staged(opened))
    val otherEnd = flip(opened, 299_990)
    val otherStart = flip(opened, 10)
    // No length: the start still tells; the end cannot be found.
    assertEquals("content", SourceIdentity.differs(id, source(otherStart, given = -1)))
    assertNull(SourceIdentity.differs(id, source(otherEnd, given = -1)))
    // A length but no reading at a position: the length and the start tell.
    assertEquals("content", SourceIdentity.differs(id, source(opened + bytes(9), seekable = false)))
    assertEquals("content", SourceIdentity.differs(id, source(otherStart, seekable = false)))
    assertNull(SourceIdentity.differs(id, source(otherEnd, seekable = false)))
    assertNull(SourceIdentity.differs(id, source(opened, seekable = false)))
  }

  @Test
  fun aSameLengthChangeOutsideTheEndsAndTheBlocksIsNotSeen() {
    // The stated limit of the check, kept visible.
    val opened = bytes(300_000)
    val blocks = SourceIdentity.probeBlocks(300_000)
    val between = (blocks[5].first + blocks[5].second).toInt() + 10
    assertTrue(between < blocks[6].first)
    assertNull(SourceIdentity.differs(SourceIdentity.of(staged(opened)), source(flip(opened, between))))
  }
}

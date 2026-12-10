package com.ghosttekz.ocudraw.community

// Before the process ends for a restart, the document work already queued
// runs to its end (NativeWork.drain).

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class NativeWorkTest {
  @Test
  fun drainWaitsForTheWriteUnderWayAndTheOnesQueuedBehindIt() {
    val io = Executors.newSingleThreadExecutor()
    val done = AtomicInteger(0)
    val started = CountDownLatch(1)
    io.execute { started.countDown(); Thread.sleep(300); done.incrementAndGet() }
    io.execute { Thread.sleep(100); done.incrementAndGet() }
    assertTrue(started.await(2, TimeUnit.SECONDS))
    val t0 = System.nanoTime()
    assertTrue(NativeWork.drain(5000, listOf(io)))
    assertEquals(2, done.get())
    assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0) >= 300)
    io.shutdown()
  }

  @Test
  fun drainSaysWhenTheTimeRanOut() {
    val io = Executors.newSingleThreadExecutor()
    val release = CountDownLatch(1)
    io.execute { release.await(10, TimeUnit.SECONDS) }
    assertFalse(NativeWork.drain(200, listOf(io)))
    release.countDown()
    assertTrue(NativeWork.drain(5000, listOf(io)))
    io.shutdown()
  }

  @Test
  fun anIdleOrShutDownQueueIsDoneAtOnce() {
    val idle = Executors.newSingleThreadExecutor()
    val gone = Executors.newSingleThreadExecutor().also { it.shutdown() }
    assertTrue(NativeWork.drain(1000, listOf(idle, gone)))
    idle.shutdown()
  }

  @Test
  fun registeredQueuesAreTheOnesDrained() {
    val io = NativeWork.register(Executors.newSingleThreadExecutor())
    val done = AtomicInteger(0)
    io.execute { Thread.sleep(150); done.incrementAndGet() }
    assertTrue(NativeWork.drain(5000))
    assertEquals(1, done.get())
  }
}

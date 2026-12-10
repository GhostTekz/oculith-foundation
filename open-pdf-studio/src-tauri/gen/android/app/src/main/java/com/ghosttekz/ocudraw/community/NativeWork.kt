package com.ghosttekz.ocudraw.community

// The app's queues of native work on the person's documents (DocumentPlugin's
// reads and writes: saves, commits, swaps, journals). A process that is about
// to end (the restart after the page's web process died) first lets the work
// already queued run to its end, so no save is cut off by the end.

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

object NativeWork {
  private val queues = CopyOnWriteArrayList<ExecutorService>()

  /** Keeps `queue` for [drain]; answers it, for `val io = NativeWork.register(...)`. */
  fun register(queue: ExecutorService): ExecutorService {
    queues.add(queue)
    return queue
  }

  /**
   * Waits until everything queued so far on every registered queue has run
   * (each queue runs its work in order, so a marker queued now runs after
   * it). True when all of it ended within `ms`; false when the time ran out
   * first. A queue that was shut down runs nothing more and counts as done.
   */
  fun drain(ms: Long, list: List<ExecutorService> = queues): Boolean {
    val end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(ms)
    for (queue in list) {
      val left = end - System.nanoTime()
      if (left <= 0) return false
      try {
        queue.submit {}.get(left, TimeUnit.NANOSECONDS)
      } catch (_: RejectedExecutionException) {
        // Shut down: nothing more runs on it.
      } catch (_: TimeoutException) {
        return false
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        return false
      } catch (_: Exception) {
        // The marker itself cannot fail; anything else means the queue ended.
      }
    }
    return true
  }
}

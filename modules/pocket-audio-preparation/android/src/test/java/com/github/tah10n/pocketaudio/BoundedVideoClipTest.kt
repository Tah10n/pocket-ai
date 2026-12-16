package com.github.tah10n.pocketaudio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class BoundedVideoClipTest {
  private fun clip() = BoundedVideoClip(1280, 720, 2_000_000)

  @Test fun acceptsPresentationOffsetsAndReorderedSamples() {
    val clip = clip()
    val offset = 5_000_000L
    val times = listOf(0L, 500_000L, 250_000L, 750_000L)
    times.forEachIndexed { index, time -> assertEquals(time, clip.accept(offset + time, 400, index == 0)) }
    clip.finish()
    assertEquals(4, clip.sampleCount)
  }

  @Test fun handlesTheExactFrameAndByteLimits() {
    val clip = clip()
    repeat(120) { clip.accept(it * 1_000_000L / 60, 3000, it == 0) }
    clip.finish()
    assertThrows(IllegalArgumentException::class.java) { clip.accept(1_999_999, 1, false) }
    val large = clip()
    repeat(4) { large.accept(it * 400_000L, BoundedVideoClip.MAX_SAMPLE_BYTES, it == 0) }
    large.finish()
    assertThrows(IllegalArgumentException::class.java) { large.accept(1_600_000, 1, false) }
  }

  @Test fun rejectsFalseDurationGapsBurstRatesAndMissingSync() {
    assertThrows(IllegalArgumentException::class.java) { clip().finish() }
    assertThrows(IllegalArgumentException::class.java) { clip().accept(0, 1024, false) }
    assertThrows(IllegalArgumentException::class.java) { clip().accept(-1, 1024, true) }
    assertThrows(IllegalArgumentException::class.java) { clip().accept(0, -1, true) }
    val duplicate = clip()
    duplicate.accept(1, 300, true)
    assertThrows(IllegalArgumentException::class.java) { duplicate.accept(1, 350, false) }
    for (presentationTime in listOf(1L, 1_900_000L, 3_000_000L)) {
      assertThrows(IllegalArgumentException::class.java) {
        val clip = BoundedVideoClip(720, 1280, 250_000)
        clip.accept(0, 1024, true)
        clip.accept(presentationTime, 1024, false)
        clip.finish()
      }
    }
  }

  @Test fun distinguishesFixableLimitsFromMalformedInput() {
    fun check(reason: VideoFailure, run: () -> Unit) {
      val error = assertThrows(VideoInputException::class.java) { run() }
      assertEquals(reason, error.causeCode)
    }
    check(VideoFailure.DURATION) { BoundedVideoClip(1280, 720, 2_000_001) }
    check(VideoFailure.RESOLUTION) { BoundedVideoClip(1080, 1920, 1_000_000) }
    check(VideoFailure.RATE) {
      val input = clip()
      input.accept(0, 300, true)
      input.accept(1_000, 300, false)
      input.finish()
    }
    check(VideoFailure.DURATION) {
      val input = clip()
      input.accept(0, 300, true)
      input.accept(1_900_000, 300, false)
      input.finish()
    }
    check(VideoFailure.SIZE) {
      val input = clip()
      repeat(5) { input.accept(it * 200_000L, BoundedVideoClip.MAX_SAMPLE_BYTES, it == 0) }
    }
  }

  @Test fun rejectsBadGeometryAndUnboundedLength() {
    for (duration in listOf(0L, 2_000_001L, Long.MAX_VALUE)) {
      assertThrows(IllegalArgumentException::class.java) { BoundedVideoClip(1280, 720, duration) }
    }
    for ((width, height) in listOf(720 to 1281, 0 to 720, 1000 to 1000, 1280 to 721)) {
      assertThrows(IllegalArgumentException::class.java) { BoundedVideoClip(width, height, 1_000_000) }
    }
  }
}

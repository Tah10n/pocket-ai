package com.github.tah10n.pocketaudio

// Only these codes cross the bridge. Provider paths and decoder messages stay private.
internal enum class VideoFailure(val code: String) {
  DURATION("ERR_VIDEO_DURATION"), RESOLUTION("ERR_VIDEO_RESOLUTION"),
  RATE("ERR_VIDEO_RATE"), SIZE("ERR_VIDEO_SIZE"), FORMAT("ERR_VIDEO_FORMAT"),
  MEMORY("ERR_VIDEO_MEMORY")
}

internal class VideoInputException(val causeCode: VideoFailure) : IllegalArgumentException()

internal fun requireVideo(condition: Boolean, reason: VideoFailure) {
  if (!condition) throw VideoInputException(reason)
}

/**
 * The model samples video at its own rate. Bound both the encoded stream and
 * its timeline: the declared duration alone may not describe the real samples.
 */
internal class BoundedVideoClip(val width: Int, val height: Int, durationUs: Long) {
  companion object {
    const val MAX_BYTES = 8 * 1024 * 1024
    const val MAX_SAMPLE_BYTES = 2 * 1024 * 1024
    const val MAX_SAMPLES = 120
    const val MAX_DURATION_US = 2_000_000L
  }

  val durationMs: Int
  var sampleCount = 0
    private set
  private var encodedBytes = 0
  private var firstUs = -1L
  private var lastUs = -1L
  private val timestamps = mutableSetOf<Long>()

  init {
    require(minOf(width, height) >= 16 && durationUs > 0)
    requireVideo(minOf(width, height) <= 720 && maxOf(width, height) <= 1280, VideoFailure.RESOLUTION)
    requireVideo(durationUs <= MAX_DURATION_US, VideoFailure.DURATION)
    durationMs = ((durationUs + 999) / 1000).toInt()
  }

  fun accept(timeUs: Long, size: Int, sync: Boolean): Long {
    require(size in 1..MAX_SAMPLE_BYTES && timeUs >= 0)
    requireVideo(encodedBytes <= MAX_BYTES - size, VideoFailure.SIZE)
    requireVideo(sampleCount < MAX_SAMPLES, VideoFailure.RATE)
    require(timestamps.add(timeUs))
    if (sampleCount == 0) {
      require(sync)
      firstUs = timeUs
    }
    val normalized = timeUs - firstUs
    require(normalized >= 0)
    requireVideo(normalized < MAX_DURATION_US, VideoFailure.DURATION)
    lastUs = maxOf(timeUs, lastUs)
    sampleCount += 1
    encodedBytes += size
    return normalized
  }

  fun finish() {
    require(sampleCount >= 2 && lastUs > firstUs)
    // rn-video.cpp calculates the frame rate from the span of the samples.
    // Include one mean frame interval and allow for microsecond rounding.
    val span = lastUs - firstUs
    requireVideo(span * sampleCount <= (MAX_DURATION_US + 1) * (sampleCount - 1), VideoFailure.DURATION)
    requireVideo(span * 60 >= (sampleCount - 1) * 1_000_000L - 60, VideoFailure.RATE)
  }
}

package com.github.tah10n.pocketaudio

import android.app.ActivityManager
import android.content.Context
import android.media.MediaCodec
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import java.io.File
import java.io.InputStream
import java.nio.ByteBuffer
import java.security.MessageDigest

/**
 * The provider URI never reaches the engine. Keep the bounded source in
 * memory and remux only the AVC track. Neither user audio nor container tags
 * should be forwarded as part of a visual question.
 */
internal object VideoClipPreparation {
  private val namePattern = Regex("draft-[0-9]{1,16}-[a-z0-9]{6}\\.clip\\.mp4")

  private class ClipSource(input: InputStream) : MediaDataSource() {
    private val bytes = ByteArray(BoundedVideoClip.MAX_BYTES)
    private var length = 0
    init {
      while (length < bytes.size) {
        val n = input.read(bytes, length, bytes.size - length)
        if (n < 0) break
        require(n > 0)
        length += n
      }
      requireVideo(input.read() == -1, VideoFailure.SIZE)
      requireVideo(length >= 12 && String(bytes, 4, 4, Charsets.US_ASCII) == "ftyp", VideoFailure.FORMAT)
    }

    override fun getSize(): Long = length.toLong()
    override fun close() { bytes.fill(0) }
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
      if (position < 0 || position >= length) return -1
      val count = minOf(size, length - position.toInt())
      bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
      return count
    }
  }

  private fun checkedFile(context: Context, name: String): File {
    require(namePattern.matches(name))
    val root = File(context.filesDir.canonicalFile, "chat-attachments")
    val file = File(root, name)
    require(root.isDirectory && file.canonicalFile == file)
    return file
  }

  private fun checkMemory(context: Context) {
    val memory = ActivityManager.MemoryInfo()
    (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(memory)
    requireVideo(!memory.lowMemory && memory.availMem - memory.threshold >= 128L * 1024 * 1024, VideoFailure.MEMORY)
  }

  fun prepare(context: Context, source: String, name: String): Map<String, Any> {
    checkMemory(context)
    val uri = Uri.parse(source)
    require(uri.scheme == "content" && !uri.authority.isNullOrBlank())
    val file = checkedFile(context, name)
    val input = requireNotNull(context.contentResolver.openInputStream(uri))
    input.use { ClipSource(it) }.use { data ->
      require(file.createNewFile())
      try {
        val extractor = MediaExtractor()
        try {
          extractor.setDataSource(data)
          val muxer = MediaMuxer(file.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
          try {
            scan(extractor, muxer)
          } finally {
            muxer.release()
          }
        } finally {
          extractor.release()
        }
        return inspect(context, name)
      } catch (error: Exception) {
        if (file.exists() && !file.delete()) throw VideoCleanupException()
        throw error
      }
    }
  }

  /** Reinspect the *remuxed* stream. Persisted JS metadata alone is not proof. */
  fun inspect(context: Context, name: String): Map<String, Any> {
    checkMemory(context)
    val file = checkedFile(context, name)
    require(file.isFile && file.length() in 1L..BoundedVideoClip.MAX_BYTES.toLong())
    val extractor = MediaExtractor()
    val info = try {
      file.inputStream().use { extractor.setDataSource(it.fd) }
      require(extractor.trackCount == 1)
      scan(extractor, null)
    } finally {
      extractor.release()
    }
    val digest = MessageDigest.getInstance("SHA-256")
    var size = 0
    file.inputStream().use { stream ->
      val chunk = ByteArray(64 * 1024)
      while (true) {
        val n = stream.read(chunk)
        if (n < 0) break
        size += n
        require(n > 0 && size <= BoundedVideoClip.MAX_BYTES)
        digest.update(chunk, 0, n)
      }
    }
    require(size.toLong() == file.length())
    return mapOf(
      "width" to info.width, "height" to info.height, "durationMs" to info.durationMs,
      "frameCount" to info.sampleCount, "sizeBytes" to size,
      "sha256" to digest.digest().joinToString("") { "%02x".format(it) }
    )
  }

  private fun scan(extractor: MediaExtractor, muxer: MediaMuxer?): BoundedVideoClip {
    require(extractor.trackCount in 1..8)
    val track = (0 until extractor.trackCount).single { index ->
      extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
    }
    val format = extractor.getTrackFormat(track)
    requireVideo(format.getString(MediaFormat.KEY_MIME) == MediaFormat.MIMETYPE_VIDEO_AVC, VideoFailure.FORMAT)
    val rotation = if (format.containsKey(MediaFormat.KEY_ROTATION)) format.getInteger(MediaFormat.KEY_ROTATION) else 0
    require(rotation == 0 || rotation == 90 || rotation == 180 || rotation == 270)
    if (format.containsKey("sar-width") || format.containsKey("sar-height")) {
      require(format.getInteger("sar-width") == format.getInteger("sar-height"))
    }
    val info = BoundedVideoClip(format.getInteger(MediaFormat.KEY_WIDTH), format.getInteger(MediaFormat.KEY_HEIGHT),
      format.getLong(MediaFormat.KEY_DURATION))
    val stream = muxer?.let {
      it.setOrientationHint(rotation)
      val output = it.addTrack(format)
      it.start()
      output
    }
    extractor.selectTrack(track)
    val buffer = ByteBuffer.allocateDirect(BoundedVideoClip.MAX_SAMPLE_BYTES)
    val sample = MediaCodec.BufferInfo()
    while (extractor.sampleTrackIndex >= 0) {
      require(extractor.sampleTrackIndex == track)
      val flags = extractor.sampleFlags
      require(flags == 0 || flags == MediaExtractor.SAMPLE_FLAG_SYNC)
      buffer.clear()
      val n = extractor.readSampleData(buffer, 0)
      val timeUs = info.accept(extractor.sampleTime, n, flags == MediaExtractor.SAMPLE_FLAG_SYNC)
      if (muxer != null && stream != null) {
        sample.set(0, n, timeUs, flags)
        muxer.writeSampleData(stream, buffer, sample)
      }
      if (!extractor.advance()) break
    }
    info.finish()
    muxer?.stop()
    return info
  }
}

internal class VideoCleanupException : Exception()

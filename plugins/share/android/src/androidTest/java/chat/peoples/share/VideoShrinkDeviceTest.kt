// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: peoples.chat's own (#1085); White Noise sends a video as it was picked.
package chat.peoples.share

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.sin
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Encodes a generated 1080p clip, as a phone records one (H.264 at 12 Mbit/s, AAC, a place), and checks what the app
 * would send: 720p, about 2.5 Mbit/s, H.264 and AAC, smaller, without the place. Run on a phone or an emulator:
 * `./gradlew :tauri-plugin-share:connectedDebugAndroidTest` in src-tauri/gen/android.
 */
@RunWith(AndroidJUnit4::class)
class VideoShrinkDeviceTest {
    private lateinit var folder: File

    @Before
    fun makeFolder() {
        folder = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "shrink-test").apply { mkdirs() }
    }

    @After
    fun removeFolder() {
        folder.deleteRecursively()
    }

    @Test
    fun a1080pClipIsSentAs720pAtAbout2Point5Mbit() {
        val source = File(folder, "source.mp4")
        SampleVideo.write(source, width = 1920, height = 1080, seconds = 4, bitsPerSecond = 12_000_000)
        assertEquals("1920", metadata(source, MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH))
        assertTrue("the sample has a place", metadata(source, MediaMetadataRetriever.METADATA_KEY_LOCATION) != null)

        val target = File(folder, "target.mp4")
        val progress = mutableListOf<Double>()
        assertEquals(ShrinkResult.Shrunk, shrink(source, target, progress))

        assertEquals("1280", metadata(target, MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH))
        assertEquals("720", metadata(target, MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT))
        assertNull("the place is gone", metadata(target, MediaMetadataRetriever.METADATA_KEY_LOCATION))
        val seconds = metadata(target, MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong() / 1000.0
        assertTrue("about as long: $seconds s", seconds in 3.5..4.5)
        val bits = target.length() * 8 / seconds
        // About 2.5 Mbit/s of video and 128 kbit/s of sound; encoders overshoot a little on a short clip.
        assertTrue("about 2.5 Mbit/s: $bits", bits < 3_500_000)
        assertTrue("smaller: ${target.length()} of ${source.length()}", target.length() * 3 < source.length())
        assertEquals(listOf(MediaFormat.MIMETYPE_VIDEO_AVC, MediaFormat.MIMETYPE_AUDIO_AAC), trackTypes(target))
        assertTrue("progress was told: $progress", progress.isNotEmpty() && progress.all { it in 0.0..1.0 })
    }

    @Test
    fun a720pClipAtALowBitRateIsSentAsItIs() {
        val source = File(folder, "small.mp4")
        SampleVideo.write(source, width = 1280, height = 720, seconds = 2, bitsPerSecond = 1_000_000)
        val target = File(folder, "target.mp4")
        assertEquals(ShrinkResult.Kept, shrink(source, target, mutableListOf()))
        assertTrue("nothing written", !target.exists())
    }

    @Test
    fun aCancelStopsTheEncodeAndLeavesNothing() {
        val source = File(folder, "source.mp4")
        SampleVideo.write(source, width = 1920, height = 1080, seconds = 4, bitsPerSecond = 12_000_000)
        val target = File(folder, "target.mp4")
        val done = CountDownLatch(1)
        var result: ShrinkResult? = null
        lateinit var shrinker: VideoShrinker
        shrinker =
            VideoShrinker(
                InstrumentationRegistry.getInstrumentation().targetContext,
                source,
                target,
                onProgress = { shrinker.cancel() },
                onDone = {
                    result = it
                    done.countDown()
                },
            )
        shrinker.start()
        assertTrue(done.await(60, TimeUnit.SECONDS))
        assertEquals(ShrinkResult.Cancelled, result)
        assertTrue("nothing left", !target.exists())
    }

    private fun shrink(
        source: File,
        target: File,
        progress: MutableList<Double>,
    ): ShrinkResult? {
        val done = CountDownLatch(1)
        var result: ShrinkResult? = null
        VideoShrinker(
            InstrumentationRegistry.getInstrumentation().targetContext,
            source,
            target,
            onProgress = { synchronized(progress) { progress.add(it) } },
            onDone = {
                result = it
                done.countDown()
            },
        ).start()
        assertTrue("in time", done.await(120, TimeUnit.SECONDS))
        return result
    }

    private fun metadata(
        file: File,
        key: Int,
    ): String? {
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(file.absolutePath)
            retriever.extractMetadata(key)
        } finally {
            retriever.release()
        }
    }

    private fun trackTypes(file: File): List<String> {
        val extractor = MediaExtractor()
        return try {
            extractor.setDataSource(file.absolutePath)
            // Video first, as the assertion names them.
            (0 until extractor.trackCount)
                .map { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)!! }
                .sortedBy { mime -> if (mime.startsWith("video/")) 0 else 1 }
        } finally {
            extractor.release()
        }
    }
}

/** A clip made on the device: moving, noisy pictures (so it takes its bits) and a tone, with a place, as a camera's. */
private object SampleVideo {
    private const val FPS = 30
    private const val SAMPLE_RATE = 44_100
    private const val TIMEOUT_US = 10_000L

    fun write(
        file: File,
        width: Int,
        height: Int,
        seconds: Int,
        bitsPerSecond: Int,
    ) {
        val muxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        muxer.setLocation(52.37f, 4.89f)
        val video = videoEncoder(width, height, bitsPerSecond)
        val audio = audioEncoder()
        var videoTrack = -1
        var audioTrack = -1
        var started = false
        val pending = mutableListOf<Triple<Boolean, java.nio.ByteBuffer, MediaCodec.BufferInfo>>()
        val frames = seconds * FPS
        val audioChunks = seconds * SAMPLE_RATE / 1024
        var frame = 0
        var chunk = 0
        var videoDone = false
        var audioDone = false
        val random = java.util.Random(7)

        fun drain(
            codec: MediaCodec,
            isVideo: Boolean,
        ): Boolean {
            val info = MediaCodec.BufferInfo()
            while (true) {
                val index = codec.dequeueOutputBuffer(info, TIMEOUT_US)
                when {
                    index == MediaCodec.INFO_TRY_AGAIN_LATER -> return false
                    index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        if (isVideo) videoTrack = muxer.addTrack(codec.outputFormat) else audioTrack = muxer.addTrack(codec.outputFormat)
                        if (videoTrack >= 0 && audioTrack >= 0 && !started) {
                            muxer.start()
                            started = true
                            for ((v, data, i) in pending) muxer.writeSampleData(if (v) videoTrack else audioTrack, data, i)
                            pending.clear()
                        }
                    }
                    index >= 0 -> {
                        val data = codec.getOutputBuffer(index)!!
                        val end = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                        if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                            data.position(info.offset)
                            data.limit(info.offset + info.size)
                            if (started) {
                                muxer.writeSampleData(if (isVideo) videoTrack else audioTrack, data, info)
                            } else {
                                val copy = java.nio.ByteBuffer.allocate(info.size).put(data).apply { flip() }
                                val kept = MediaCodec.BufferInfo().apply { set(0, info.size, info.presentationTimeUs, info.flags) }
                                pending.add(Triple(isVideo, copy, kept))
                            }
                        }
                        codec.releaseOutputBuffer(index, false)
                        if (end) return true
                    }
                }
            }
        }

        while (!videoDone || !audioDone) {
            if (frame <= frames) {
                val index = video.dequeueInputBuffer(TIMEOUT_US)
                if (index >= 0) {
                    val time = frame * 1_000_000L / FPS
                    if (frame == frames) {
                        video.queueInputBuffer(index, 0, 0, time, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    } else {
                        val image = video.getInputImage(index)!!
                        val y = image.planes[0]
                        for (row in 0 until height) {
                            for (column in 0 until width step 4) {
                                val value = ((column + row + frame * 12) and 0xff) xor (random.nextInt(48))
                                y.buffer.put(row * y.rowStride + column * y.pixelStride, value.toByte())
                                for (step in 1 until 4) {
                                    if (column + step < width) {
                                        y.buffer.put(row * y.rowStride + (column + step) * y.pixelStride, (value + step * 9).toByte())
                                    }
                                }
                            }
                        }
                        for (plane in 1..2) {
                            val chroma = image.planes[plane]
                            for (row in 0 until height / 2) {
                                for (column in 0 until width / 2) {
                                    chroma.buffer.put(
                                        row * chroma.rowStride + column * chroma.pixelStride,
                                        (128 + ((row + frame) % 64) - 32).toByte(),
                                    )
                                }
                            }
                        }
                        video.queueInputBuffer(index, 0, width * height * 3 / 2, time, 0)
                    }
                    frame += 1
                }
            }
            if (chunk <= audioChunks) {
                val index = audio.dequeueInputBuffer(TIMEOUT_US)
                if (index >= 0) {
                    val time = chunk * 1024L * 1_000_000 / SAMPLE_RATE
                    if (chunk == audioChunks) {
                        audio.queueInputBuffer(index, 0, 0, time, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                    } else {
                        val buffer = audio.getInputBuffer(index)!!.order(java.nio.ByteOrder.LITTLE_ENDIAN)
                        buffer.clear()
                        for (sample in 0 until 1024) {
                            val t = (chunk * 1024 + sample).toDouble() / SAMPLE_RATE
                            buffer.putShort((sin(2 * PI * 440 * t) * 8000).toInt().toShort())
                        }
                        audio.queueInputBuffer(index, 0, 2048, time, 0)
                    }
                    chunk += 1
                }
            }
            if (!videoDone) videoDone = drain(video, true)
            if (!audioDone) audioDone = drain(audio, false)
        }
        video.stop()
        video.release()
        audio.stop()
        audio.release()
        muxer.stop()
        muxer.release()
    }

    private fun videoEncoder(
        width: Int,
        height: Int,
        bitsPerSecond: Int,
    ): MediaCodec {
        val format =
            MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
                setInteger(MediaFormat.KEY_BIT_RATE, bitsPerSecond)
                setInteger(MediaFormat.KEY_FRAME_RATE, FPS)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            }
        return MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC).apply {
            configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            start()
        }
    }

    private fun audioEncoder(): MediaCodec {
        val format =
            MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, SAMPLE_RATE, 1).apply {
                setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
            }
        return MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC).apply {
            configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            start()
        }
    }
}

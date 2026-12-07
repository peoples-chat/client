// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise Android sends a video as it was picked, with only its container metadata removed
// (whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/media/VideoMetadataScrubber.kt). Making it smaller first
// is peoples.chat's own (#1085), with the limits Brian approved: 720p at about 2.5 Mbit/s.
package chat.peoples.share

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.Metadata
import androidx.media3.common.MimeTypes
import androidx.media3.container.Mp4OrientationData
import androidx.media3.effect.Presentation
import androidx.media3.muxer.Muxer
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.DefaultMuxer
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.File

/** What a video is before it is sent: its size as shown, and how many bits a second it takes. */
internal data class VideoProbe(
    /** Width and height as shown, after the rotation the file names. */
    val width: Int,
    val height: Int,
    /** All of its tracks together; null when neither the file nor its length says. */
    val bitsPerSecond: Long?,
)

/** What a video becomes: sent as it is, or encoded at this size. */
internal sealed interface ShrinkPlan {
    data object Keep : ShrinkPlan

    data class Encode(
        val width: Int,
        val height: Int,
    ) : ShrinkPlan
}

/**
 * How large a video may go out (#1085): at most 1280 pixels on its long side (720p), about 2.5 Mbit/s of H.264, AAC
 * sound. One already within that is sent as it is.
 */
internal object VideoShrinkPolicy {
    /** The long side of 720p. */
    const val MAX_LONG_SIDE = 1280

    /** The video track's bit rate the encoder is asked for. */
    const val VIDEO_BITS_PER_SECOND = 2_500_000

    /** What AAC sound may add to a video that is kept: the encoder's own 128 kbit/s and some room for a camera's. */
    const val AUDIO_ALLOWANCE_BITS_PER_SECOND = 192_000

    /** A whole file at most this many bits a second, at 720p or less, is kept. */
    const val KEEP_BITS_PER_SECOND = VIDEO_BITS_PER_SECOND.toLong() + AUDIO_ALLOWANCE_BITS_PER_SECOND

    /** The size as shown: a quarter turn swaps the sides. */
    fun shown(
        width: Int,
        height: Int,
        rotationDegrees: Int,
    ): Pair<Int, Int> = if (Math.floorMod(rotationDegrees, 180) == 90) height to width else width to height

    /** Bits a second from the file's size and its length; null without a length. */
    fun bitsPerSecond(
        byteCount: Long,
        durationMs: Long,
    ): Long? = if (durationMs > 0 && byteCount >= 0) byteCount * 8 * 1000 / durationMs else null

    /**
     * Keep when the long side is at most 1280 and the bit rate at most 2.5 Mbit/s with sound; else encode at most 1280 on
     * the long side, the aspect ratio kept, never larger than it is, both sides even (as encoders want them).
     */
    fun plan(probe: VideoProbe): ShrinkPlan {
        val long = maxOf(probe.width, probe.height)
        val small = long in 1..MAX_LONG_SIDE
        if (small && probe.bitsPerSecond != null && probe.bitsPerSecond <= KEEP_BITS_PER_SECOND) return ShrinkPlan.Keep
        val (width, height) = target(probe.width, probe.height)
        return ShrinkPlan.Encode(width, height)
    }

    /** At most 1280 on the long side, never upscaled, the ratio kept, even sides of at least 2. */
    fun target(
        width: Int,
        height: Int,
    ): Pair<Int, Int> {
        val long = maxOf(width, height)
        if (width <= 0 || height <= 0) return 0 to 0
        val scale = if (long > MAX_LONG_SIDE) MAX_LONG_SIDE.toDouble() / long else 1.0
        fun even(side: Int): Int = (Math.round(side * scale / 2.0) * 2).toInt().coerceAtLeast(2)
        return even(width) to even(height)
    }

    /** Of what the muxer is told, only the rotation goes into the file: no place, no time, no camera. */
    fun keepsMetadata(entry: Metadata.Entry): Boolean = entry is Mp4OrientationData
}

/** A muxer that writes no metadata but the rotation: the place a camera recorded is never sent. */
internal class RotationOnlyMuxer(
    private val inner: Muxer,
) : Muxer by inner {
    override fun addMetadataEntry(metadataEntry: Metadata.Entry) {
        if (VideoShrinkPolicy.keepsMetadata(metadataEntry)) inner.addMetadataEntry(metadataEntry)
    }
}

internal class RotationOnlyMuxerFactory(
    private val inner: Muxer.Factory,
) : Muxer.Factory by inner {
    override fun create(path: String): Muxer = RotationOnlyMuxer(inner.create(path))
}

/** How an encode ended. */
internal sealed interface ShrinkResult {
    /** Already small: nothing was written. */
    data object Kept : ShrinkResult

    /** Written to the target. */
    data object Shrunk : ShrinkResult

    data object Cancelled : ShrinkResult

    /** Not encoded; the target is gone. Its text names no file. */
    data class Failed(
        val reason: String,
    ) : ShrinkResult
}

/**
 * One video made smaller with Media3's Transformer, on a thread of its own. [onProgress] hears 0 to 1 while it encodes;
 * [onDone] hears once how it ended. [cancel] stops it, from any thread.
 */
internal class VideoShrinker(
    private val context: Context,
    private val source: File,
    private val target: File,
    private val onProgress: (Double) -> Unit,
    private val onDone: (ShrinkResult) -> Unit,
) {
    private val thread = HandlerThread("video-shrink").apply { start() }
    private val handler = Handler(thread.looper)
    private var transformer: Transformer? = null
    private var ended = false

    fun start() {
        handler.post {
            val probe =
                try {
                    probe(source)
                } catch (error: Exception) {
                    null
                }
            when (val plan = probe?.let(VideoShrinkPolicy::plan)) {
                null -> end(ShrinkResult.Failed("not a readable video"))
                ShrinkPlan.Keep -> end(ShrinkResult.Kept)
                is ShrinkPlan.Encode -> encode(plan)
            }
        }
    }

    fun cancel() {
        handler.post {
            transformer?.cancel()
            end(ShrinkResult.Cancelled)
        }
    }

    private fun encode(plan: ShrinkPlan.Encode) {
        val encoders =
            DefaultEncoderFactory
                .Builder(context)
                .setRequestedVideoEncoderSettings(
                    VideoEncoderSettings.Builder().setBitrate(VideoShrinkPolicy.VIDEO_BITS_PER_SECOND).build(),
                ).build()
        val running =
            Transformer
                .Builder(context)
                .setLooper(thread.looper)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setEncoderFactory(encoders)
                .setMuxerFactory(RotationOnlyMuxerFactory(DefaultMuxer.Factory()))
                .addListener(
                    object : Transformer.Listener {
                        override fun onCompleted(
                            composition: Composition,
                            exportResult: ExportResult,
                        ) {
                            end(if (target.length() > 0) ShrinkResult.Shrunk else ShrinkResult.Failed("nothing written"))
                        }

                        override fun onError(
                            composition: Composition,
                            exportResult: ExportResult,
                            exportException: ExportException,
                        ) {
                            end(ShrinkResult.Failed("the encoder failed (${exportException.errorCode})"))
                        }
                    },
                ).build()
        val presentation: Effect =
            Presentation.createForWidthAndHeight(plan.width, plan.height, Presentation.LAYOUT_SCALE_TO_FIT)
        val item =
            EditedMediaItem
                .Builder(MediaItem.fromUri(Uri.fromFile(source)))
                .setEffects(Effects(listOf(), listOf(presentation)))
                .build()
        transformer = running
        target.delete()
        try {
            running.start(item, target.absolutePath)
        } catch (error: Exception) {
            end(ShrinkResult.Failed("the encoder did not start"))
            return
        }
        poll()
    }

    private fun poll() {
        val running = transformer ?: return
        if (ended) return
        val holder = ProgressHolder()
        if (running.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) {
            onProgress(holder.progress.coerceIn(0, 100) / 100.0)
        }
        handler.postDelayed({ poll() }, PROGRESS_EVERY_MS)
    }

    private fun end(result: ShrinkResult) {
        if (ended) return
        ended = true
        transformer = null
        if (result !is ShrinkResult.Shrunk) target.delete()
        thread.quitSafely()
        onDone(result)
    }

    companion object {
        const val PROGRESS_EVERY_MS = 200L

        /** The size as shown and the bit rate, as the platform reads them. */
        fun probe(source: File): VideoProbe {
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(source.absolutePath)
                fun number(key: Int): Long? = retriever.extractMetadata(key)?.toLongOrNull()
                val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toInt() ?: 0
                val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toInt() ?: 0
                require(width > 0 && height > 0) { "no video track" }
                val rotation = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toInt() ?: 0
                val (shownWidth, shownHeight) = VideoShrinkPolicy.shown(width, height, rotation)
                val bits =
                    number(MediaMetadataRetriever.METADATA_KEY_BITRATE)
                        ?: number(MediaMetadataRetriever.METADATA_KEY_DURATION)?.let {
                            VideoShrinkPolicy.bitsPerSecond(source.length(), it)
                        }
                return VideoProbe(shownWidth, shownHeight, bits)
            } finally {
                retriever.release()
            }
        }
    }
}

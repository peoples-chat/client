// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: peoples.chat's own (#1085); White Noise sends a video as it was picked.
package chat.peoples.share

import androidx.media3.container.Mp4LocationData
import androidx.media3.container.Mp4OrientationData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoShrinkPolicyTest {
    @Test
    fun aVideoLargerThan720pIsMade720pWithItsRatio() {
        assertEquals(1280 to 720, VideoShrinkPolicy.target(1920, 1080))
        assertEquals(720 to 1280, VideoShrinkPolicy.target(1080, 1920))
        assertEquals(1280 to 720, VideoShrinkPolicy.target(3840, 2160))
        // 4:3, and an odd result made even.
        assertEquals(1280 to 960, VideoShrinkPolicy.target(1440, 1080))
        assertEquals(1280 to 534, VideoShrinkPolicy.target(1919, 801))
    }

    @Test
    fun aSmallVideoIsNeverMadeLarger() {
        assertEquals(640 to 360, VideoShrinkPolicy.target(640, 360))
        assertEquals(1280 to 720, VideoShrinkPolicy.target(1280, 720))
        assertEquals(0 to 0, VideoShrinkPolicy.target(0, 720))
    }

    @Test
    fun aQuarterTurnSwapsTheSidesAsShown() {
        assertEquals(1080 to 1920, VideoShrinkPolicy.shown(1920, 1080, 90))
        assertEquals(1080 to 1920, VideoShrinkPolicy.shown(1920, 1080, 270))
        assertEquals(1920 to 1080, VideoShrinkPolicy.shown(1920, 1080, 180))
        assertEquals(1920 to 1080, VideoShrinkPolicy.shown(1920, 1080, -180))
    }

    @Test
    fun only720pAtAbout2Point5MbitPerSecondIsKept() {
        val keep = VideoShrinkPolicy.KEEP_BITS_PER_SECOND
        assertEquals(2_692_000L, keep)
        assertEquals(ShrinkPlan.Keep, VideoShrinkPolicy.plan(VideoProbe(1280, 720, keep)))
        assertEquals(ShrinkPlan.Keep, VideoShrinkPolicy.plan(VideoProbe(720, 1280, 1_000_000)))
        // Too many bits at 720p: encoded at its own size.
        assertEquals(ShrinkPlan.Encode(1280, 720), VideoShrinkPolicy.plan(VideoProbe(1280, 720, keep + 1)))
        // Larger than 720p, whatever its bit rate.
        assertEquals(ShrinkPlan.Encode(1280, 720), VideoShrinkPolicy.plan(VideoProbe(1920, 1080, 500_000)))
        // A bit rate nobody can tell: encoded.
        assertEquals(ShrinkPlan.Encode(640, 360), VideoShrinkPolicy.plan(VideoProbe(640, 360, null)))
    }

    @Test
    fun theBitRateComesFromTheSizeAndTheLength() {
        // Brian's clip: 120 MB in 1:49 is about 8.8 Mbit/s.
        assertEquals(8_807_339L, VideoShrinkPolicy.bitsPerSecond(120_000_000, 109_000))
        assertNull(VideoShrinkPolicy.bitsPerSecond(1_000, 0))
        assertEquals(2_500_000, VideoShrinkPolicy.VIDEO_BITS_PER_SECOND)
        assertEquals(1280, VideoShrinkPolicy.MAX_LONG_SIDE)
    }

    @Test
    fun onlyTheRotationIsWrittenNotThePlace() {
        assertTrue(VideoShrinkPolicy.keepsMetadata(Mp4OrientationData(90)))
        assertFalse(VideoShrinkPolicy.keepsMetadata(Mp4LocationData(52.37f, 4.89f)))
    }
}

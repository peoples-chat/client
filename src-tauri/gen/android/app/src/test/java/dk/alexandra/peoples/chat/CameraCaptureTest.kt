// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/conversation/media/ConversationCameraCaptureKindTest.kt
// and PendingCameraCaptureFilesTest.kt (which capture a launch asks for; an empty output is never handed on).
package dk.alexandra.peoples.chat

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CameraCaptureTest {
  // The file fields of the page: src/features/onboarding/ProfilePhotoField.tsx (profile, onboarding and group photos)
  // and pickerAccept in src/features/conversation/attach/options.ts (the chat's camera, photos and files).
  private val profilePhoto = arrayOf("image/*")
  private val chatCamera = arrayOf("image/*", "video/*")

  @Test
  fun takePhotoOpensTheCameraForAPhoto() {
    assertEquals(CaptureKind.Photo, CameraCapture.kind(profilePhoto, captureEnabled = true))
    assertEquals(CaptureKind.Photo, CameraCapture.kind(chatCamera, captureEnabled = true))
    // Chromium may hand the types over as one string.
    assertEquals(CaptureKind.Photo, CameraCapture.kind(arrayOf("image/*,video/*"), captureEnabled = true))
    assertEquals(CaptureKind.Photo, CameraCapture.kind(arrayOf("image/jpeg", "image/png"), captureEnabled = true))
  }

  @Test
  fun aFieldWithoutTypesTakesAPhoto() {
    assertEquals(CaptureKind.Photo, CameraCapture.kind(arrayOf(), captureEnabled = true))
    assertEquals(CaptureKind.Photo, CameraCapture.kind(arrayOf(""), captureEnabled = true))
  }

  @Test
  fun aFieldForVideosOnlyRecordsAVideo() {
    assertEquals(CaptureKind.Video, CameraCapture.kind(arrayOf("video/*"), captureEnabled = true))
    assertEquals(CaptureKind.Video, CameraCapture.kind(arrayOf("video/mp4", " VIDEO/webm"), captureEnabled = true))
  }

  @Test
  fun choosePhotoStillOpensThePicker() {
    assertNull(CameraCapture.kind(profilePhoto, captureEnabled = false))
    assertNull(CameraCapture.kind(chatCamera, captureEnabled = false))
    assertNull(CameraCapture.kind(arrayOf("*/*"), captureEnabled = false))
  }

  @Test
  fun onlyAnOutputWithBytesGoesBackToThePage() {
    val folder = Files.createTempDirectory("capture").toFile()
    try {
      val output = File.createTempFile("capture_", ".jpg", folder)
      // Cancelled: the camera wrote nothing.
      assertFalse(CameraCapture.readable(output))
      output.writeBytes(byteArrayOf(1, 2, 3))
      assertTrue(CameraCapture.readable(output))
      output.delete()
      assertFalse(CameraCapture.readable(output))
    } finally {
      folder.deleteRecursively()
    }
  }
}

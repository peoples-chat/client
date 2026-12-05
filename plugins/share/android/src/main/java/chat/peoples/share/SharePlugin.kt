// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/share/OutboundShare.kt (the send
// intent, its chooser without this app, and "no share target"), share/SharePayload.kt and ShareFileImporter.kt (what
// another app shares: its text and streams, copied once into the app) and whitenoise-ios/whitenoise-ios/Components/
// WNPhotoSourcePicker.swift (the system's photo picker, which needs no permission)
package chat.peoples.share

import android.app.Activity
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.util.UUID

@InvokeArg
internal class OutboundFileArg {
    var path: String = ""
    var mediaType: String = ""
    var fileName: String = ""
}

@InvokeArg
internal class ShareArgs {
    var text: String? = null
    var files: Array<OutboundFileArg> = arrayOf()
    var mediaType: String = "text/plain"
    var title: String = ""
}

@InvokeArg
internal class PickArgs {
    var limit: Int = 1
}

@InvokeArg
internal class ListenArgs {
    lateinit var events: Channel
}

/** A file larger than any attachment is not copied. */
private const val MAX_COPY_BYTES = 512L * 1024 * 1024

/**
 * What another app shares is copied within White Noise's intake bounds (ShareFileImporter.kt, ShareImportLimits.kt,
 * PrivateShareFiles.kt, ShareStaging.kt, FileBackedPicks.kt), before the user has chosen a chat.
 */
internal object ShareIntake {
    /** The composer's limit of attachments (`SHARE_STREAM_MAX_ITEMS`); the rest count as not readable. */
    const val MAX_ITEMS = 10

    /** The AEAD tag MDK adds to each attachment, which the batch budget counts. */
    const val TAG_BYTES = 16L

    /** MDK's `MAX_FILE_MEDIA_CIPHERTEXT_BYTES`: all copies of one share, with their tags. */
    const val BATCH_CIPHERTEXT_BYTES = 900L * 1024 * 1024

    /** One file that is not a picture (`FILE_BACKED_ATTACHMENT_MAX_BYTES`). */
    const val DOCUMENT_BYTES = 512L * 1024 * 1024 - TAG_BYTES

    /** One picture (`PRIVATE_SHARE_MAX_BYTES`). */
    const val IMAGE_BYTES = 64L * 1024 * 1024

    /** Left free for the database and the rest of the app (`FILE_BACKED_DISK_RESERVE_BYTES`). */
    const val DISK_RESERVE_BYTES = 64L * 1024 * 1024

    /** 60 s for each 256 MiB of the batch budget, as `importTimeoutMs`: four minutes. */
    const val TIMEOUT_MS = 60_000L * (1 + (BATCH_CIPHERTEXT_BYTES - 1) / (256L * 1024 * 1024))

    /** `MAX_SHARE_FILENAME_CHARS`. */
    const val MAX_NAME_CHARS = 120

    /** What one more copy may take: what is left of the batch after its tag, and of the disk after the reserve. */
    fun budget(
        usedCiphertextBytes: Long,
        usableDiskBytes: Long,
    ): Long =
        minOf(
            BATCH_CIPHERTEXT_BYTES - usedCiphertextBytes - TAG_BYTES,
            usableDiskBytes - DISK_RESERVE_BYTES,
        ).coerceAtLeast(0L)

    /** The most one file may be: a picture less than another file. */
    fun fileBytes(mediaType: String): Long = if (mediaType.startsWith("image/")) IMAGE_BYTES else DOCUMENT_BYTES

    /**
     * White Noise's `sanitizeShareFilename`: no path or control characters, no leading or trailing dots, at most 120
     * characters with a short extension kept. Null when nothing usable is left.
     */
    fun safeName(name: String?): String? {
        val safe =
            (name ?: "file")
                .map { char ->
                    when {
                        char == '/' || char == '\\' -> '_'
                        char.isISOControl() || Character.getType(char) == Character.FORMAT.toInt() -> '_'
                        else -> char
                    }
                }.joinToString("")
                .trim()
                .trim('.')
        if (safe.isBlank()) return null
        val dot = safe.lastIndexOf('.')
        val extension = if (dot in 1 until safe.lastIndex && safe.length - dot <= 16) safe.substring(dot) else ""
        val stem = if (extension.isEmpty()) safe else safe.dropLast(extension.length)
        return stem.take(MAX_NAME_CHARS - extension.length) + extension
    }
}

/** How much a shared file's copy may take, and until when. */
private class CopyBounds(
    val maxBytes: Long,
    val deadlineNanos: Long,
)

@TauriPlugin
class SharePlugin(
    private val activity: Activity,
) : Plugin(activity) {
    /** The tokens of the share under way, which end when the app is in front again. */
    private var lent: List<String> = emptyList()

    /** Whether the open picker takes more than one. */
    private var pickingMany = false

    /** Where what other apps share goes, once the back end listens; until then it waits here. */
    private var incoming: Channel? = null
    private var waiting: JSObject? = null

    override fun load(webView: WebView) {
        val started = activity.intent
        // What an earlier run picked and did not hand on; then what the app was started with.
        Thread {
            pickedRoot().deleteRecursively()
            receive(started)
        }.start()
        consume(started)
    }

    /** Another share, while the app runs (it is `singleTask`). */
    override fun onNewIntent(intent: Intent) {
        if (!isShare(intent)) return
        consume(intent)
        Thread { receive(intent) }.start()
    }

    @Command
    fun listenIncoming(invoke: Invoke) {
        val events = invoke.parseArgs(ListenArgs::class.java).events
        activity.runOnUiThread {
            incoming = events
            waiting?.let { events.send(it) }
            waiting = null
            invoke.resolve()
        }
    }

    private fun isShare(intent: Intent?) = intent?.action == Intent.ACTION_SEND || intent?.action == Intent.ACTION_SEND_MULTIPLE

    /** Handled once: a recreated activity does not share it again. */
    private fun consume(intent: Intent?) {
        if (isShare(intent) && activity.intent === intent) activity.intent = Intent(Intent.ACTION_MAIN)
    }

    /**
     * Takes nonblank text and the streams of `ACTION_SEND` and `ACTION_SEND_MULTIPLE` (SharePayload.kt), copies what other
     * apps lend (`content:` only, and none of this app's own), and hands it on. Runs off the main thread. As White Noise's
     * `ShareFileImporter`: at most the composer's ten, one batch budget with free space kept, one deadline; what is left
     * out counts as not readable.
     */
    private fun receive(intent: Intent?) {
        if (!isShare(intent) || intent == null) return
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.takeIf { it.isNotBlank() }
        val streams = streams(intent)
        if (text == null && streams.isEmpty()) return
        val files = JSArray()
        var failed = (streams.size - ShareIntake.MAX_ITEMS).coerceAtLeast(0)
        val deadline = System.nanoTime() + ShareIntake.TIMEOUT_MS * 1_000_000
        var used = 0L
        for (uri in streams.take(ShareIntake.MAX_ITEMS)) {
            val foreign = uri.scheme == "content" && uri.authority?.startsWith(activity.packageName) != true
            val budget = ShareIntake.budget(used, activity.cacheDir.usableSpace)
            val inTime = System.nanoTime() < deadline
            val file = if (foreign && budget > 0 && inTime) keep(uri, CopyBounds(budget, deadline)) else null
            if (file == null) {
                failed += 1
            } else {
                files.put(file)
                used += file.getLong("byteCount") + ShareIntake.TAG_BYTES
            }
        }
        val received = JSObject().put("files", files).put("failed", failed)
        if (text != null) received.put("text", text)
        activity.runOnUiThread {
            val events = incoming
            // A newer share replaces one that still waits; the back end deletes the older copies.
            if (events == null) waiting = received else events.send(received)
        }
    }

    @Suppress("DEPRECATION")
    private fun streams(intent: Intent): List<Uri> {
        val listed: List<Uri> =
            if (intent.action == Intent.ACTION_SEND) {
                listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
            } else {
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
            }
        val fromClip =
            intent.clipData?.let { clip -> (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } }.orEmpty()
        val chosen = if (listed.isNotEmpty() || intent.action == Intent.ACTION_SEND) listed else fromClip
        return chosen.filter { it.toString().isNotBlank() }.distinct()
    }

    @Command
    fun share(invoke: Invoke) {
        val args = invoke.parseArgs(ShareArgs::class.java)
        val text = args.text?.takeIf { it.isNotBlank() }
        val streams = args.files.map { OutboundFiles.lend(activity, File(it.path), it.fileName, it.mediaType) }
        val uris = streams.map { it.second }
        val send =
            Intent(if (uris.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND).apply {
                type = args.mediaType
                text?.let { putExtra(Intent.EXTRA_TEXT, it) }
                when (uris.size) {
                    0 -> Unit
                    1 -> putExtra(Intent.EXTRA_STREAM, uris.single())
                    else -> putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
                }
                if (uris.isNotEmpty()) {
                    clipData =
                        ClipData.newRawUri("shared attachment", uris.first()).also { clip ->
                            uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
                        }
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
            }
        @Suppress("DEPRECATION")
        val matches = activity.packageManager.queryIntentActivities(send, PackageManager.MATCH_DEFAULT_ONLY)
        // No empty chooser, and nothing sent back into this app.
        if (matches.none { it.activityInfo.packageName != activity.packageName }) {
            OutboundFiles.end(streams.map { it.first })
            invoke.resolve(JSObject().put("completed", false).put("noTarget", true))
            return
        }
        val own =
            matches
                .filter { it.activityInfo.packageName == activity.packageName }
                .map { ComponentName(it.activityInfo.packageName, it.activityInfo.name) }
                .plus(ComponentName(activity, activity.javaClass))
                .distinct()
        val chooser =
            Intent.createChooser(send, args.title).apply {
                putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, own.toTypedArray())
            }
        OutboundFiles.end(lent)
        lent = streams.map { it.first }
        try {
            startActivityForResult(invoke, chooser, "shared")
        } catch (error: Exception) {
            OutboundFiles.end(lent)
            lent = emptyList()
            invoke.reject("the chooser did not open")
        }
    }

    /** The app is in front again: the chosen app has had the files. */
    @ActivityCallback
    fun shared(
        invoke: Invoke,
        result: ActivityResult,
    ) {
        OutboundFiles.end(lent)
        lent = emptyList()
        invoke.resolve(JSObject().put("completed", true).put("noTarget", false))
    }

    @Command
    fun pickMedia(invoke: Invoke) {
        val limit = invoke.parseArgs(PickArgs::class.java).limit.coerceAtLeast(1)
        val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)
        val intent =
            try {
                pickingMany = limit > 1
                if (pickingMany) {
                    ActivityResultContracts.PickMultipleVisualMedia(limit).createIntent(activity, request)
                } else {
                    ActivityResultContracts.PickVisualMedia().createIntent(activity, request)
                }
            } catch (error: IllegalArgumentException) {
                // More than the system's picker takes at once.
                pickingMany = true
                ActivityResultContracts.PickMultipleVisualMedia().createIntent(activity, request)
            }
        startActivityForResult(invoke, intent, "picked")
    }

    @ActivityCallback
    fun picked(
        invoke: Invoke,
        result: ActivityResult,
    ) {
        val uris: List<Uri> =
            if (pickingMany) {
                ActivityResultContracts.PickMultipleVisualMedia().parseResult(result.resultCode, result.data)
            } else {
                listOfNotNull(ActivityResultContracts.PickVisualMedia().parseResult(result.resultCode, result.data))
            }
        // Copies can be large: not on the main thread.
        Thread {
            val files = JSArray()
            var failed = 0
            for (uri in uris) {
                val file = keep(uri)
                if (file == null) failed += 1 else files.put(file)
            }
            invoke.resolve(JSObject().put("files", files).put("failed", failed))
        }.start()
    }

    private fun pickedRoot() = File(activity.cacheDir, "picked")

    /**
     * A copy in a folder of its own, as the system's grant ends with the activity. The picker's copies are bounded by the
     * largest attachment; a share's by `bounds`.
     */
    private fun keep(
        uri: Uri,
        bounds: CopyBounds? = null,
    ): JSObject? {
        val resolver = activity.contentResolver
        val mediaType = resolver.getType(uri) ?: ""
        var name =
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
        name =
            if (bounds != null) {
                ShareIntake.safeName(name) ?: "file"
            } else {
                name?.replace('/', '_')?.takeIf { it.isNotBlank() && it != "." && it != ".." } ?: "media"
            }
        val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mediaType)
        if (extension != null && !name.contains('.')) name = "$name.$extension"
        val most = bounds?.let { minOf(it.maxBytes, ShareIntake.fileBytes(mediaType)) } ?: MAX_COPY_BYTES
        val folder = File(pickedRoot(), UUID.randomUUID().toString())
        val target = File(folder, name)
        return try {
            folder.mkdirs()
            val input = resolver.openInputStream(uri) ?: throw IllegalStateException("nothing to read")
            input.use { from ->
                target.outputStream().use { to ->
                    val buffer = ByteArray(64 * 1024)
                    var copied = 0L
                    while (true) {
                        val read = from.read(buffer)
                        if (read < 0) break
                        copied += read
                        if (copied > most) throw IllegalStateException("too large")
                        if (bounds != null && System.nanoTime() > bounds.deadlineNanos) throw IllegalStateException("too late")
                        to.write(buffer, 0, read)
                    }
                    // White Noise refuses an empty share (`ShareImportError.Empty`).
                    if (bounds != null && copied == 0L) throw IllegalStateException("empty")
                }
            }
            JSObject()
                .put("path", target.absolutePath)
                .put("fileName", name)
                .put("mediaType", mediaType)
                .put("byteCount", target.length())
        } catch (error: Exception) {
            folder.deleteRecursively()
            null
        }
    }
}

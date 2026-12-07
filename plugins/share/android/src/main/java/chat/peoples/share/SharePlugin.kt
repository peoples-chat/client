// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/share/OutboundShare.kt (the send
// intent, its chooser without this app, and "no share target"), share/SharePayload.kt and ShareFileImporter.kt (what
// another app shares: its text and streams, copied once into the app) and whitenoise-ios/whitenoise-ios/Components/
// WNPhotoSourcePicker.swift (the system's photo picker, which needs no permission); saveToPhotos from
// ui/conversation/media/MediaViewer.kt (the viewer's Save) and MediaStoreSave.kt (the gallery entry, pending until written).
// The recent photos of the attach sheet (recentMedia, takeRecent) are the design's m-attach (#1062); White Noise reads no
// photo library. shrinkVideo (VideoShrink.kt) is peoples.chat's own (#1085): White Noise sends a video as it was picked.
package chat.peoples.share

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ComponentName
import android.content.ContentResolver
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Size
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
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
internal class SaveArgs {
    var path: String = ""
    var mediaType: String = ""
    var fileName: String = ""
}

/**
 * White Noise's gallery save (MediaStoreSave.kt): a picture into Pictures/<app>, a film into Movies/<app>, held pending until
 * it is written whole so no other app sees half of it, and deleted again when any step fails.
 */
internal object GallerySave {
    const val FOLDER = "peoples.chat"

    /** Where it goes: Movies for a film, Pictures for anything else the back end lets through. */
    fun relativePath(mediaType: String): String =
        if (mediaType.startsWith("video/")) "${Environment.DIRECTORY_MOVIES}/$FOLDER" else "${Environment.DIRECTORY_PICTURES}/$FOLDER"

    /** True when saved; throws when the library did not take it. Android 10 and later. */
    @RequiresApi(Build.VERSION_CODES.Q)
    fun save(
        resolver: ContentResolver,
        source: File,
        fileName: String,
        mediaType: String,
    ): Boolean {
        val video = mediaType.startsWith("video/")
        val collection =
            if (video) {
                MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            } else {
                MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            }
        val values =
            ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, ShareIntake.safeName(fileName) ?: if (video) "video" else "image")
                put(MediaStore.MediaColumns.MIME_TYPE, mediaType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath(mediaType))
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
        val uri = resolver.insert(collection, values) ?: throw IllegalStateException("MediaStore made no entry")
        try {
            val output = resolver.openOutputStream(uri) ?: throw IllegalStateException("MediaStore gave no stream")
            output.use { to -> source.inputStream().use { from -> from.copyTo(to, 64 * 1024) } }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            if (resolver.update(uri, values, null, null) <= 0) throw IllegalStateException("MediaStore did not publish it")
            return true
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }
}

@InvokeArg
internal class ListenArgs {
    lateinit var events: Channel
}

@InvokeArg
internal class RecentArgs {
    var limit: Int = 0
}

@InvokeArg
internal class TakeRecentArgs {
    var id: String = ""
}

@InvokeArg
internal class ShrinkArgs {
    /** The back end's name for it, to cancel it by. */
    var job: String = ""
    var source: String = ""
    var target: String = ""
    lateinit var progress: Channel
}

@InvokeArg
internal class CancelShrinkArgs {
    var job: String = ""
}

/** The library's pictures and videos from Android 13: all of them. */
private const val LIBRARY = "library"

/** From Android 14: only those the user chose. */
private const val LIBRARY_SELECTED = "librarySelected"

/** Up to Android 12: shared storage, which holds the library. */
private const val LIBRARY_LEGACY = "libraryLegacy"

/** Where the plugin remembers that the user was asked for the library once. */
private const val PREFERENCES = "chat.peoples.share"
private const val LIBRARY_ASKED = "libraryAsked"

/** The side of a thumbnail in pixels: the strip's 84 dp at up to twice that, and a little more. */
private const val THUMBNAIL_SIDE = 192

/**
 * The attach sheet's strip of recent photos (#1062), the design's m-attach, which White Noise has not: what access the
 * Android version has, and which permissions ask for it.
 */
internal object RecentLibrary {
    fun aliases(sdk: Int): Array<String> =
        when {
            sdk >= 34 -> arrayOf(LIBRARY, LIBRARY_SELECTED)
            sdk >= 33 -> arrayOf(LIBRARY)
            else -> arrayOf(LIBRARY_LEGACY)
        }

    /** "full", "limited" (Android 14 and later: only what the user chose) or "denied". */
    fun access(
        sdk: Int,
        granted: (String) -> Boolean,
    ): String =
        when {
            sdk >= 33 && granted(LIBRARY) -> "full"
            sdk >= 34 && granted(LIBRARY_SELECTED) -> "limited"
            sdk < 33 && granted(LIBRARY_LEGACY) -> "full"
            else -> "denied"
        }

    /** The id the back end keeps for one of them: its kind and its MediaStore id. */
    fun id(
        video: Boolean,
        mediaId: Long,
    ) = "${if (video) "video" else "image"}:$mediaId"

    fun parse(id: String): Pair<Boolean, Long>? {
        val (kind, number) = id.split(':', limit = 2).takeIf { it.size == 2 } ?: return null
        val mediaId = number.toLongOrNull() ?: return null
        return when (kind) {
            "image" -> false to mediaId
            "video" -> true to mediaId
            else -> null
        }
    }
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

@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO], alias = LIBRARY),
        Permission(strings = [Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED], alias = LIBRARY_SELECTED),
        Permission(strings = [Manifest.permission.READ_EXTERNAL_STORAGE], alias = LIBRARY_LEGACY),
    ],
)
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

    /**
     * Into the gallery, which needs no permission from Android 10 on. Android 9 and older would need the storage permission,
     * which the app does not ask for: it answers `saved: false`, and the page offers the share sheet.
     */
    @Command
    fun saveToPhotos(invoke: Invoke) {
        val args = invoke.parseArgs(SaveArgs::class.java)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            invoke.resolve(JSObject().put("saved", false))
            return
        }
        // A film can be large: not on the main thread.
        Thread {
            try {
                GallerySave.save(activity.contentResolver, File(args.path), args.fileName, args.mediaType)
                invoke.resolve(JSObject().put("saved", true))
            } catch (error: Exception) {
                // Its text can name the file: it is left out.
                invoke.reject("the gallery did not take it")
            }
        }.start()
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

    /** The limit of the listing that waits for the user's answer. */
    private var recentLimit = 0

    private fun libraryAccess() =
        RecentLibrary.access(Build.VERSION.SDK_INT) { alias -> getPermissionState(alias) == PermissionState.GRANTED }

    /**
     * The newest `limit` photos and videos the app may see, newest first, each with a small square JPEG. The first time,
     * the system asks for the library; after that only what the user allowed is read, also when that is nothing.
     */
    @Command
    fun recentMedia(invoke: Invoke) {
        val limit = invoke.parseArgs(RecentArgs::class.java).limit
        val preferences = activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        if (libraryAccess() == "denied" && !preferences.getBoolean(LIBRARY_ASKED, false)) {
            preferences.edit().putBoolean(LIBRARY_ASKED, true).apply()
            recentLimit = limit
            requestPermissionForAliases(RecentLibrary.aliases(Build.VERSION.SDK_INT), invoke, "libraryAnswered")
        } else {
            listRecent(invoke, limit)
        }
    }

    @PermissionCallback
    fun libraryAnswered(invoke: Invoke) {
        listRecent(invoke, recentLimit)
    }

    private fun listRecent(
        invoke: Invoke,
        limit: Int,
    ) {
        val access = libraryAccess()
        if (access == "denied" || limit <= 0) {
            invoke.resolve(JSObject().put("access", access).put("items", JSArray()))
            return
        }
        Thread {
            val items = JSArray()
            val columns = mutableListOf(MediaStore.Files.FileColumns._ID, MediaStore.Files.FileColumns.MEDIA_TYPE)
            if (Build.VERSION.SDK_INT >= 29) columns += MediaStore.MediaColumns.DURATION
            val images = MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE
            val videos = MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
            try {
                activity.contentResolver
                    .query(
                        MediaStore.Files.getContentUri("external"),
                        columns.toTypedArray(),
                        "${MediaStore.Files.FileColumns.MEDIA_TYPE} IN ($images, $videos)",
                        null,
                        "${MediaStore.MediaColumns.DATE_ADDED} DESC",
                    )?.use { cursor ->
                        // With access to what the user chose (Android 14), MediaStore gives only that.
                        while (items.length() < limit && cursor.moveToNext()) {
                            val mediaId = cursor.getLong(0)
                            val video = cursor.getInt(1) == videos
                            val thumbnail = thumbnail(video, mediaId) ?: continue
                            val item =
                                JSObject()
                                    .put("id", RecentLibrary.id(video, mediaId))
                                    .put("video", video)
                                    .put("thumbnail", thumbnail)
                            if (video && columns.size > 2 && !cursor.isNull(2)) item.put("durationMs", cursor.getLong(2))
                            items.put(item)
                        }
                    }
            } catch (error: Exception) {
                // Nothing readable: no strip.
            }
            invoke.resolve(JSObject().put("access", access).put("items", items))
        }.start()
    }

    private fun contentUri(
        video: Boolean,
        mediaId: Long,
    ): Uri {
        val collection = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        return ContentUris.withAppendedId(collection, mediaId)
    }

    @Suppress("DEPRECATION")
    private fun thumbnail(
        video: Boolean,
        mediaId: Long,
    ): String? {
        val resolver = activity.contentResolver
        val bitmap: Bitmap? =
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    resolver.loadThumbnail(contentUri(video, mediaId), Size(THUMBNAIL_SIDE, THUMBNAIL_SIDE), null)
                } else if (video) {
                    MediaStore.Video.Thumbnails.getThumbnail(resolver, mediaId, MediaStore.Video.Thumbnails.MINI_KIND, null)
                } else {
                    MediaStore.Images.Thumbnails.getThumbnail(resolver, mediaId, MediaStore.Images.Thumbnails.MINI_KIND, null)
                }
            } catch (error: Exception) {
                null
            }
        bitmap ?: return null
        val bytes = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.JPEG, 70, bytes)
        return "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
    }

    /** Copies one of the listing into the picker's folder, as `pickMedia` copies what was picked. */
    @Command
    fun takeRecent(invoke: Invoke) {
        val parsed = RecentLibrary.parse(invoke.parseArgs(TakeRecentArgs::class.java).id)
        if (parsed == null || libraryAccess() == "denied") {
            invoke.resolve(JSObject().put("files", JSArray()).put("failed", 1))
            return
        }
        val (video, mediaId) = parsed
        Thread {
            val files = JSArray()
            val file = keep(contentUri(video, mediaId))
            if (file != null) files.put(file)
            invoke.resolve(JSObject().put("files", files).put("failed", if (file == null) 1 else 0))
        }.start()
    }

    /** The encodes under way, by the back end's name. */
    private val shrinking = java.util.concurrent.ConcurrentHashMap<String, VideoShrinker>()

    /**
     * Makes a picked or shared video smaller before it goes into a draft (#1085): `kept` when it is small already (nothing
     * written), `shrunk` when `target` holds the new file, `cancelled`; rejected when it could not be encoded. 0 to 1 goes
     * to `progress` while it encodes.
     */
    @Command
    fun shrinkVideo(invoke: Invoke) {
        val args = invoke.parseArgs(ShrinkArgs::class.java)
        if (args.job.isEmpty() || shrinking.containsKey(args.job)) {
            invoke.reject("an encode needs a name of its own")
            return
        }
        val events = args.progress
        val shrinker =
            VideoShrinker(
                activity.applicationContext,
                File(args.source),
                File(args.target),
                onProgress = { fraction -> events.send(JSObject().put("fraction", fraction)) },
                onDone = { result ->
                    shrinking.remove(args.job)
                    when (result) {
                        ShrinkResult.Kept -> invoke.resolve(JSObject().put("outcome", "kept"))
                        ShrinkResult.Shrunk -> invoke.resolve(JSObject().put("outcome", "shrunk"))
                        ShrinkResult.Cancelled -> invoke.resolve(JSObject().put("outcome", "cancelled"))
                        is ShrinkResult.Failed -> invoke.reject(result.reason)
                    }
                },
            )
        shrinking[args.job] = shrinker
        shrinker.start()
    }

    /** Stops an encode; its `shrinkVideo` answers `cancelled`. One that is not under way is no error. */
    @Command
    fun cancelVideoShrink(invoke: Invoke) {
        shrinking[invoke.parseArgs(CancelShrinkArgs::class.java).job]?.cancel()
        invoke.resolve()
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

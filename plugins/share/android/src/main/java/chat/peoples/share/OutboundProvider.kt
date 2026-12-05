// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/share/PrivateShareProvider.kt (read-only,
// name and size only, nothing written or deleted through it)
package chat.peoples.share

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID

/** A file lent for one share, by its token. */
internal class Lent(
    val file: File,
    val name: String,
    val mediaType: String,
)

/** The files of the share under way. Nothing else can be read through the provider, and nothing after the share ends. */
internal object OutboundFiles {
    private val lent = HashMap<String, Lent>()

    fun lend(
        context: Context,
        file: File,
        name: String,
        mediaType: String,
    ): Pair<String, Uri> {
        val token = UUID.randomUUID().toString()
        synchronized(lent) { lent[token] = Lent(file, name, mediaType) }
        val uri =
            Uri
                .Builder()
                .scheme("content")
                .authority("${context.packageName}.share")
                .appendPath(token)
                .appendPath(name)
                .build()
        return token to uri
    }

    fun get(uri: Uri): Lent? {
        val token = uri.pathSegments.firstOrNull() ?: return null
        return synchronized(lent) { lent[token] }
    }

    fun end(tokens: Collection<String>) {
        synchronized(lent) { tokens.forEach { lent.remove(it) } }
    }
}

class OutboundProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun getType(uri: Uri): String? = OutboundFiles.get(uri)?.mediaType

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? {
        val lent = OutboundFiles.get(uri) ?: return null
        val columns = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        return MatrixCursor(columns).apply {
            addRow(
                columns.map { column ->
                    when (column) {
                        OpenableColumns.DISPLAY_NAME -> lent.name
                        OpenableColumns.SIZE -> lent.file.length()
                        else -> null
                    }
                },
            )
        }
    }

    override fun openFile(
        uri: Uri,
        mode: String,
    ): ParcelFileDescriptor {
        val lent = OutboundFiles.get(uri)
        if (mode != "r" || lent == null || !lent.file.isFile) throw FileNotFoundException("Unavailable share file")
        return ParcelFileDescriptor.open(lent.file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun insert(
        uri: Uri,
        values: ContentValues?,
    ): Uri? = throw UnsupportedOperationException()

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = throw UnsupportedOperationException()

    override fun delete(
        uri: Uri,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = throw UnsupportedOperationException()
}

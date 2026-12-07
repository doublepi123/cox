package dev.doublepi.cox.mobile

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.URLDecoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

internal enum class DownloadCollection { Images, Videos, Downloads }

internal data class DownloadTarget(val name: String, val mimeType: String, val collection: DownloadCollection)

private val MEDIA_EXTENSIONS = mapOf(
    "image/png" to "png",
    "image/jpeg" to "jpg",
    "image/gif" to "gif",
    "image/webp" to "webp",
    "image/heic" to "heic",
    "image/avif" to "avif",
    "image/bmp" to "bmp",
    "video/mp4" to "mp4",
    "video/webm" to "webm",
    "video/quicktime" to "mov",
)
private val EXTENSION_MEDIA = MEDIA_EXTENSIONS.entries.associate { (mime, extension) -> extension to mime } +
    mapOf("jpeg" to "image/jpeg")

internal fun downloadTarget(suggestedName: String, mimeType: String?): DownloadTarget {
    val sanitized = suggestedName.replace(Regex("[\\\\/\\p{Cntrl}]"), "_")
        .replace("..", "_").take(180).trim().ifEmpty { "download" }
    val extension = sanitized.substringAfterLast('.', "").lowercase().takeIf { sanitized.contains('.') }
    val declared = mimeType?.substringBefore(';')?.trim()?.lowercase()
        ?.takeIf { it.isNotEmpty() && it != "application/octet-stream" }
    val resolved = declared ?: extension?.let(EXTENSION_MEDIA::get) ?: "application/octet-stream"
    val mediaExtension = MEDIA_EXTENSIONS[resolved]
    val collection = when {
        mediaExtension == null -> DownloadCollection.Downloads
        resolved.startsWith("image/") -> DownloadCollection.Images
        else -> DownloadCollection.Videos
    }
    val name = if (mediaExtension != null && extension == null) "$sanitized.$mediaExtension" else sanitized
    return DownloadTarget(name, resolved, collection)
}

internal fun blobDownloadName(contentDisposition: String?, mimeType: String?, now: Date = Date()): String {
    val disposition = contentDisposition.orEmpty()
    val encoded = Regex("filename\\*\\s*=\\s*UTF-8''([^;]+)", RegexOption.IGNORE_CASE).find(disposition)
        ?.groupValues?.get(1)?.let { runCatching { URLDecoder.decode(it.trim(), "UTF-8") }.getOrNull() }
    val plain = Regex("filename\\s*=\\s*\"?([^\";]+)\"?", RegexOption.IGNORE_CASE).find(disposition)
        ?.groupValues?.get(1)?.trim()
    val named = (encoded ?: plain)?.takeIf { it.isNotBlank() }
        ?: "Cox_" + SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(now)
    return downloadTarget(named, mimeType).name
}

internal class DownloadDestination(private val context: Context, suggestedName: String, mimeType: String?) : Closeable {
    private val target = downloadTarget(suggestedName, mimeType)
    private val uri = if (Build.VERSION.SDK_INT >= 29) insertMediaStoreEntry() else null
    private val file = if (uri == null) {
        val directory = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
            ?: throw IOException("Downloads storage is unavailable")
        File(directory, ".${UUID.randomUUID()}.part")
    } else null
    val output: OutputStream = try {
        if (uri != null) context.contentResolver.openOutputStream(uri) ?: throw IOException("Cannot open download")
        else requireNotNull(file).outputStream()
    } catch (error: Exception) {
        uri?.let { context.contentResolver.delete(it, null, null) }
        throw error
    }
    private var published = false
    val collection: DownloadCollection get() = target.collection

    private fun insertMediaStoreEntry(): Uri {
        val (collectionUri, directory) = when (target.collection) {
            DownloadCollection.Images -> MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to
                Environment.DIRECTORY_PICTURES
            DownloadCollection.Videos -> MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to
                Environment.DIRECTORY_MOVIES
            DownloadCollection.Downloads -> MediaStore.Downloads.EXTERNAL_CONTENT_URI to Environment.DIRECTORY_DOWNLOADS
        }
        return context.contentResolver.insert(collectionUri, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, target.name)
            put(MediaStore.MediaColumns.MIME_TYPE, target.mimeType)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$directory/Cox")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }) ?: throw IOException("Cannot create download")
    }

    fun publish() {
        output.close()
        if (uri != null && Build.VERSION.SDK_INT >= 29) {
            check(context.contentResolver.update(uri, ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }, null, null) == 1)
        } else {
            val partial = requireNotNull(file)
            val destination = File(partial.parentFile, "${UUID.randomUUID()}-${target.name}")
            check(partial.renameTo(destination)) { "Cannot publish download" }
        }
        published = true
    }

    override fun close() {
        try { output.close() } finally {
            if (!published) {
                uri?.let { context.contentResolver.delete(it, null, null) }
                file?.delete()
            }
        }
    }
}

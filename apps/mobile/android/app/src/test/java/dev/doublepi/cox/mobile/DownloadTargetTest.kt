package dev.doublepi.cox.mobile

import java.util.Calendar
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Test

class DownloadTargetTest {
    @Test fun imagesGoToTheGalleryWithTheirRealType() {
        assertEquals(
            DownloadTarget("cox-response-1.png", "image/png", DownloadCollection.Images),
            downloadTarget("cox-response-1.png", "image/png"),
        )
        assertEquals(
            DownloadTarget("photo.jpeg", "image/jpeg", DownloadCollection.Images),
            downloadTarget("photo.jpeg", "application/octet-stream"),
        )
        assertEquals(
            DownloadTarget("clip.mp4", "video/mp4", DownloadCollection.Videos),
            downloadTarget("clip", "video/mp4; codecs=avc1"),
        )
    }

    @Test fun anUnnamedImageGetsAnExtensionGalleriesRecognize() {
        assertEquals("download.png", downloadTarget("download", "image/png").name)
        assertEquals("download.webp", downloadTarget("", "IMAGE/WEBP").name)
    }

    @Test fun otherFilesStayInDownloads() {
        assertEquals(
            DownloadTarget("report.pdf", "application/pdf", DownloadCollection.Downloads),
            downloadTarget("report.pdf", "application/pdf"),
        )
        assertEquals(
            DownloadTarget("notes.txt", "application/octet-stream", DownloadCollection.Downloads),
            downloadTarget("notes.txt", null),
        )
        assertEquals(DownloadCollection.Downloads, downloadTarget("icon.svg", "image/svg+xml").collection)
        assertEquals("__etc_passwd", downloadTarget("../etc/passwd", null).name)
    }

    @Test fun blobDownloadsKeepTheOfferedNameOrGetATimestamp() {
        val now = Calendar.getInstance(TimeZone.getDefault()).apply { set(2026, Calendar.DECEMBER, 8, 2, 8, 3) }.time
        assertEquals("cox-response.png", blobDownloadName("attachment; filename=\"cox-response.png\"", "image/png", now))
        assertEquals("回答.png", blobDownloadName("attachment; filename*=UTF-8''%E5%9B%9E%E7%AD%94.png", "image/png", now))
        assertEquals("Cox_20261208_020803.png", blobDownloadName("", "image/png", now))
        assertEquals("Cox_20261208_020803", blobDownloadName(null, "", now))
    }
}

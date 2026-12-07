package dev.doublepi.cox.mobile

import android.content.ContentUris
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 29)
class DownloadDestinationTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)

    @Test fun savedImagesAppearInThePhotoGallery() {
        val name = "cox-test-${UUID.randomUUID()}"
        DownloadDestination(context, name, "image/png").use { destination ->
            destination.output.write(png)
            destination.publish()
        }
        val images = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val projection = arrayOf(
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.RELATIVE_PATH,
            MediaStore.MediaColumns.MIME_TYPE,
        )
        val row = context.contentResolver.query(
            images,
            projection,
            "${MediaStore.MediaColumns.DISPLAY_NAME} = ?",
            arrayOf("$name.png"),
            null,
        ).use { cursor ->
            assertNotNull(cursor)
            assertEquals(1, cursor!!.count)
            cursor.moveToFirst()
            Triple(cursor.getLong(0), cursor.getString(1), cursor.getString(2))
        }
        val uri = ContentUris.withAppendedId(images, row.first)
        try {
            assertEquals("Pictures/Cox/", row.second)
            assertEquals("image/png", row.third)
            assertArrayEquals(png, context.contentResolver.openInputStream(uri)!!.use { it.readBytes() })
        } finally {
            context.contentResolver.delete(uri, null, null)
        }
    }
}

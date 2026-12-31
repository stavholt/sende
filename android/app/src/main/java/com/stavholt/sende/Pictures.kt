package com.stavholt.sende

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.net.Uri
import java.io.File

/** Makes JPG copies of photos, keeping when and where they were taken. */
object Pictures {
    private val KEEP = listOf(
        ExifInterface.TAG_DATETIME, ExifInterface.TAG_DATETIME_ORIGINAL, ExifInterface.TAG_DATETIME_DIGITIZED,
        ExifInterface.TAG_OFFSET_TIME, ExifInterface.TAG_OFFSET_TIME_ORIGINAL, ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL,
        ExifInterface.TAG_GPS_LATITUDE, ExifInterface.TAG_GPS_LATITUDE_REF, ExifInterface.TAG_GPS_LONGITUDE, ExifInterface.TAG_GPS_LONGITUDE_REF,
        ExifInterface.TAG_GPS_ALTITUDE, ExifInterface.TAG_GPS_ALTITUDE_REF, ExifInterface.TAG_GPS_DATESTAMP, ExifInterface.TAG_GPS_TIMESTAMP,
        ExifInterface.TAG_EXPOSURE_TIME, ExifInterface.TAG_F_NUMBER, ExifInterface.TAG_ISO_SPEED_RATINGS, ExifInterface.TAG_FOCAL_LENGTH,
    )

    /** One at a time: a big photo needs a lot of memory while it's open. Null if it can't be read. */
    @Synchronized
    fun toJpeg(ctx: Context, uri: Uri): ByteArray? {
        val tmp = File.createTempFile("photo", ".jpg", ctx.cacheDir)
        return try {
            // Turned the right way up here, so the copy needs no rotation note.
            val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri)) { d, _, _ -> d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE }
            tmp.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 94, it) }
            bitmap.recycle()
            try {
                val from = ctx.contentResolver.openInputStream(uri)!!.use { ExifInterface(it) }
                ExifInterface(tmp.path).run {
                    for (tag in KEEP) from.getAttribute(tag)?.let { setAttribute(tag, it) }
                    saveAttributes()
                }
            } catch (_: Exception) {} // the picture matters more than its notes
            tmp.readBytes()
        } catch (e: Exception) {
            null
        } catch (e: OutOfMemoryError) {
            null
        } finally {
            tmp.delete()
        }
    }
}

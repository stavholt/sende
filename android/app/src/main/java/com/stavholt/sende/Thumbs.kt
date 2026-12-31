package com.stavholt.sende

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import android.util.Size
import android.widget.ImageView
import java.util.concurrent.Executors

/** Small pictures of photos and videos, loaded in the background and kept in memory. */
object Thumbs {
    private val cache = object : LruCache<String, Bitmap>(12 * 1024 * 1024) {
        override fun sizeOf(key: String, b: Bitmap) = b.byteCount
    }
    private val pool = Executors.newFixedThreadPool(2) { r -> Thread(r, "thumbs").apply { isDaemon = true; priority = Thread.MIN_PRIORITY } }
    private val main = Handler(Looper.getMainLooper())

    fun load(ctx: Context, uri: Uri): Bitmap? = cache.get(uri.toString()) ?: try {
        ctx.contentResolver.loadThumbnail(uri, Size(256, 256), null).also { cache.put(uri.toString(), it) }
    } catch (e: Exception) { null }

    /** Swaps the file type icon for the picture, once there is one. */
    fun into(view: ImageView, uri: Uri?) {
        val key = uri?.toString() ?: ""
        view.setTag(R.id.thumb_uri, key)
        if (uri == null) return
        val app = view.context.applicationContext
        cache.get(key)?.let { show(view, it); return }
        pool.execute {
            val b = load(app, uri) ?: return@execute
            // The row may show another file by now.
            main.post { if (view.getTag(R.id.thumb_uri) == key) show(view, b) }
        }
    }

    private fun show(view: ImageView, b: Bitmap) {
        view.imageTintList = null
        view.clipToOutline = true
        view.scaleType = ImageView.ScaleType.CENTER_CROP
        view.setImageBitmap(b)
    }
}

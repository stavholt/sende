package com.stavholt.sende

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.stavholt.sende.core.Backend
import com.stavholt.sende.core.HttpError
import com.stavholt.sende.core.OutFile
import com.stavholt.sende.core.PartFile
import com.stavholt.sende.core.Piece
import com.stavholt.sende.core.Resumed
import com.stavholt.sende.core.Saved
import com.stavholt.sende.core.TextItem
import com.stavholt.sende.core.safeName
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Connects the transfer server to Android: picked files to send, and Downloads/Sende for received ones. */
class AndroidBackend(context: Context, override val mode: String) : Backend {
    private val ctx = context.applicationContext
    private val cr = ctx.contentResolver
    private val files = CopyOnWriteArrayList<OutFile>()
    private val uris = ConcurrentHashMap<String, Uri>()
    private val nextId = AtomicInteger(1)

    override val deviceName: String get() = Store.deviceName(ctx)

    // ------------------------------------------------------------ sending

    /** Adds picked/shared files. Returns how many were added. */
    fun addUris(list: List<Uri>): Int {
        var added = 0
        for (uri in list) {
            if (uris.containsValue(uri)) continue
            try {
                cr.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {
                // not a persistable grant (share sheet, photo picker): fine while the app runs
            }
            var name: String? = null
            var size = -1L
            try {
                cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val si = c.getColumnIndex(OpenableColumns.SIZE)
                        if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni)
                        if (si >= 0 && !c.isNull(si)) size = c.getLong(si)
                    }
                }
            } catch (_: Exception) {}
            if (size < 0) {
                size = try {
                    cr.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1L
                } catch (e: Exception) { -1L }
            }
            if (size < 0) continue // can't send a file of unknown size
            val fileName = safeName(name ?: uri.lastPathSegment ?: "file")
            val mime = cr.getType(uri) ?: mimeOf(fileName)
            val id = "f" + nextId.getAndIncrement()
            uris[id] = uri
            files.add(OutFile(id, fileName, size, mime))
            added++
        }
        return added
    }

    override fun outbox(): List<OutFile> = files.toList()

    fun uriOf(id: String): Uri? = uris[id]

    override val deviceId: String = Store.deviceId(ctx)

    override fun isTrusted(key: String) = Store.isTrusted(ctx, key)

    override fun trust(key: String, name: String) = Store.trust(ctx, key, name)

    override fun thumbnail(file: OutFile): ByteArray? = uris[file.id]?.let { Thumbs.load(ctx, it) }?.let { b ->
        ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.JPEG, 82, it) }.toByteArray()
    }

    override fun jpeg(file: OutFile): ByteArray? = uris[file.id]?.let { Pictures.toJpeg(ctx, it) }

    // ------------------------------------------------------------ text and links

    private val notes = CopyOnWriteArrayList<TextItem>()

    override fun texts(): List<TextItem> = notes.toList()

    fun addText(text: String) {
        notes.add(TextItem("n" + nextId.getAndIncrement(), text))
    }

    // ------------------------------------------------------------ folders

    private class Entry(val path: String, val uri: Uri, val size: Long, val timeMs: Long)

    private val folders = ConcurrentHashMap<String, List<Entry>>()

    /** Set for "Back up new photos": what to remember once this folder has been sent. */
    private val marks = ConcurrentHashMap<String, Long>()

    /**
     * Offers a whole folder as one ZIP. With [newerThanMs], only photos and videos newer than that.
     * Slow for big folders, so call it off the main thread. Returns the number of files.
     */
    fun addFolder(tree: Uri, newerThanMs: Long? = null): Int {
        val list = mutableListOf<Entry>()
        walk(tree, DocumentsContract.getTreeDocumentId(tree), "", newerThanMs, list, 0)
        if (list.isEmpty()) return 0
        val id = "d" + nextId.getAndIncrement()
        val name = if (newerThanMs != null) {
            "Photos " + SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        } else folderName(tree)
        folders[id] = list
        if (newerThanMs != null) marks[id] = list.maxOf { it.timeMs }
        files.add(OutFile(id, name, list.sumOf { it.size }, "application/zip", list.size))
        return list.size
    }

    private fun folderName(tree: Uri): String {
        val doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        val name = try {
            cr.query(doc, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        } catch (e: Exception) { null }
        return safeName(name ?: "Folder")
    }

    private fun walk(tree: Uri, docId: String, prefix: String, newerThanMs: Long?, into: MutableList<Entry>, depth: Int) {
        if (depth > 20) return
        val cols = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
        val inner = mutableListOf<Pair<String, String>>()
        cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId), cols, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                val id = c.getString(0)
                val name = safeName(c.getString(1) ?: continue)
                val mime = c.getString(2) ?: ""
                if (name.startsWith("_trashed") || name.startsWith("_pending")) continue
                if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                    inner.add(id to name)
                    continue
                }
                val time = c.getLong(4)
                if (newerThanMs != null && (time <= newerThanMs || !(mime.startsWith("image/") || mime.startsWith("video/")))) continue
                into.add(Entry(prefix + name, DocumentsContract.buildDocumentUriUsingTree(tree, id), maxOf(0, c.getLong(3)), time))
            }
        }
        for ((id, name) in inner) walk(tree, id, "$prefix$name/", newerThanMs, into, depth + 1)
    }

    /** Straight to another Sende app, a folder stays a folder instead of becoming a ZIP. */
    override fun pieces(file: OutFile): List<Piece> = folders[file.id]?.map { e ->
        Piece(file.name + if ('/' in e.path) "/" + e.path.substringBeforeLast('/') else "", e.path.substringAfterLast('/'), e.size, e.timeMs) { at -> open(e.uri, at) }
    } ?: super.pieces(file)

    override fun writeZip(file: OutFile, out: OutputStream, onBytes: (Int) -> Unit) {
        val zip = ZipOutputStream(BufferedOutputStream(out, 1 shl 18))
        zip.setLevel(Deflater.NO_COMPRESSION) // photos and videos don't get smaller, so don't spend time on it
        val buf = ByteArray(1 shl 18)
        for (e in folders[file.id] ?: throw HttpError(404, "not found")) {
            // Deleted since the folder was chosen: leave it out rather than lose the rest.
            val input = try { cr.openInputStream(e.uri) } catch (x: Exception) { null } ?: continue
            input.use {
                zip.putNextEntry(ZipEntry(e.path).apply { if (e.timeMs > 0) time = e.timeMs })
                while (true) {
                    val n = it.read(buf)
                    if (n < 0) break
                    zip.write(buf, 0, n)
                    onBytes(n)
                }
                zip.closeEntry()
            }
        }
        zip.finish()
        zip.flush()
    }

    /** Called when an offered item has fully arrived somewhere. */
    fun delivered(id: String) {
        marks[id]?.let { if (it > Store.backupMark(ctx)) Store.setBackupMark(ctx, it) }
    }

    override fun openRead(file: OutFile, offset: Long): InputStream {
        return open(uris[file.id] ?: throw HttpError(404, "file not found"), offset)
    }

    private fun open(uri: Uri, offset: Long): InputStream {
        val pfd = try { cr.openFileDescriptor(uri, "r") } catch (e: Exception) { if (BuildConfig.DEBUG) android.util.Log.i("Sende", "opening $uri", e); null }
            ?: throw HttpError(404, "The file can't be opened any more. Pick it again.")
        val input = ParcelFileDescriptor.AutoCloseInputStream(pfd)
        if (offset > 0) {
            try {
                input.channel.position(offset)
            } catch (e: Exception) {
                var left = offset
                while (left > 0) {
                    val n = input.skip(left)
                    if (n <= 0) {
                        if (input.read() < 0) throw IOException("file shorter than expected")
                        left--
                    } else left -= n
                }
            }
        }
        return input
    }

    // ------------------------------------------------------------ receiving

    private class MediaPart(val uri: Uri, val pfd: ParcelFileDescriptor) : PartFile {
        val size: Long get() = try { android.system.Os.fstat(pfd.fileDescriptor).st_size } catch (e: Exception) { -1 }
        val channel: FileChannel = FileOutputStream(pfd.fileDescriptor).channel

        override fun write(buf: ByteBuffer, pos: Long) {
            var p = pos
            while (buf.hasRemaining()) p += channel.write(buf, p)
        }

        override fun close() {
            try { channel.close() } catch (_: IOException) {}
            try { pfd.close() } catch (_: IOException) {}
        }
    }

    private fun folder(dir: String) = if (dir.isEmpty()) FOLDER else "$FOLDER$dir/"

    override fun alreadySaved(dir: String, name: String, size: Long): Boolean =
        savedIn(MediaStore.Downloads.EXTERNAL_CONTENT_URI, folder(dir), name, size) ||
            (dir.isEmpty() && gallery(name)?.let { savedIn(it, GALLERY, name, size) } == true) ||
            (isHeic(name) && Store.wasConverted(ctx, name, size))

    /** The Gallery's collection for this file, or null if it isn't a photo or video. */
    private fun gallery(name: String): Uri? = mimeOf(name).let {
        if (it.startsWith("image/")) MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        else if (it.startsWith("video/")) MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        else null
    }

    private fun isHeic(name: String) = name.substringAfterLast('.', "").lowercase() in setOf("heic", "heif")

    private fun savedIn(where: Uri, path: String, name: String, size: Long): Boolean = try {
        cr.query(
            where, arrayOf(MediaStore.MediaColumns._ID),
            "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.SIZE}=? AND " +
                "${MediaStore.MediaColumns.RELATIVE_PATH}=? AND ${MediaStore.MediaColumns.IS_PENDING}=0",
            arrayOf(name, size.toString(), path), null,
        )?.use { c ->
            // Listed isn't enough: a cleaner app may have deleted the file itself.
            generateSequence { if (c.moveToNext()) c.getLong(0) else null }.any { id ->
                try { cr.openFileDescriptor(android.content.ContentUris.withAppendedId(where, id), "r")?.use { it.statSize == size } == true } catch (e: Exception) { false }
            }
        } ?: false
    } catch (e: Exception) {
        false
    }

    private fun create(where: Uri, path: String, name: String): Uri? = try {
        cr.insert(where, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeOf(name))
            put(MediaStore.MediaColumns.RELATIVE_PATH, path)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        })
    } catch (e: IllegalArgumentException) { null } // a photo type the Gallery doesn't take

    override fun createPart(dir: String, name: String, size: Long): PartFile {
        // Loose photos and videos go to the Gallery. Whole folders stay together in Downloads.
        val album = if (dir.isEmpty() && Store.toGallery(ctx)) gallery(name) else null
        val uri = album?.let { create(it, GALLERY, name) }
            ?: create(MediaStore.Downloads.EXTERNAL_CONTENT_URI, folder(dir), name)
            ?: throw IOException("Couldn't create the file")
        val pfd = try {
            cr.openFileDescriptor(uri, "rw")
        } catch (e: Exception) {
            null
        }
        if (pfd == null) {
            try { cr.delete(uri, null, null) } catch (_: Exception) {}
            throw IOException("Couldn't open the file in Downloads")
        }
        return MediaPart(uri, pfd)
    }

    private val journal = Store.journal(ctx)

    /** Android deletes unfinished files after a week, so stop offering them a little earlier. */
    fun dropOldParts() {
        for (p in journal.takeOlderThan(System.currentTimeMillis() - 6L * 24 * 60 * 60 * 1000)) {
            try { cr.delete(Uri.parse(p.ref), null, null) } catch (_: Exception) {}
        }
    }

    override fun resume(key: String): Resumed? {
        val p = journal.get(key) ?: return null
        val uri = Uri.parse(p.ref)
        val pfd = try { cr.openFileDescriptor(uri, "rw") } catch (e: Exception) { null }
        if (pfd == null) {
            journal.remove(key)
            return null
        }
        return Resumed(MediaPart(uri, pfd), p.have)
    }

    override fun remember(key: String, part: PartFile, have: Set<Int>) =
        journal.put(key, (part as MediaPart).uri.toString(), have, System.currentTimeMillis())

    override fun forget(key: String) = journal.remove(key)

    override fun commit(part: PartFile, name: String, mtimeMs: Long): Saved {
        val p = part as MediaPart
        try { p.channel.force(false) } catch (_: IOException) {}
        val size = p.size
        p.close()
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.IS_PENDING, 0)
            if (mtimeMs > 0) put(MediaStore.MediaColumns.DATE_MODIFIED, mtimeMs / 1000)
        }
        try { cr.update(p.uri, values, null, null) } catch (e: RuntimeException) {
            // Android still lists an old file by this name that a cleaner app deleted. Never lose what
            // just arrived over that: save it under a new name.
            val dot = name.lastIndexOf('.').let { if (it > 0) it else name.length }
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name.substring(0, dot) + " " + System.currentTimeMillis() / 1000 % 100_000 + name.substring(dot))
            cr.update(p.uri, values, null, null)
        }
        var saved = name
        try {
            cr.query(p.uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst() && !c.isNull(0)) saved = c.getString(0)
            }
        } catch (_: Exception) {}
        if (isHeic(name) && Store.toJpg(ctx)) saveAsJpg(p.uri, saved, mtimeMs)?.let {
            Store.converted(ctx, name, size)
            return it
        }
        return Saved(saved, p.uri.toString())
    }

    /** Replaces a HEIC photo by a JPG beside it. The original is only removed once the JPG is safely there. */
    private fun saveAsJpg(heic: Uri, name: String, mtimeMs: Long): Saved? {
        val jpg = Pictures.toJpeg(ctx, heic) ?: return null
        val path = cr.query(heic, arrayOf(MediaStore.MediaColumns.RELATIVE_PATH), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } ?: return null
        val jpgName = name.substringBeforeLast('.') + ".jpg"
        val where = if (path.startsWith(Environment.DIRECTORY_DCIM)) MediaStore.Images.Media.EXTERNAL_CONTENT_URI else MediaStore.Downloads.EXTERNAL_CONTENT_URI
        val uri = create(where, path, jpgName) ?: return null
        try {
            (cr.openOutputStream(uri) ?: throw IOException("no stream")).use { it.write(jpg) }
            cr.update(uri, ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
                if (mtimeMs > 0) put(MediaStore.MediaColumns.DATE_MODIFIED, mtimeMs / 1000)
            }, null, null)
            cr.delete(heic, null, null)
            return Saved(jpgName, uri.toString())
        } catch (e: Exception) {
            try { cr.delete(uri, null, null) } catch (_: Exception) {}
            return null
        }
    }

    override fun discard(part: PartFile) {
        val p = part as MediaPart
        p.close()
        try { cr.delete(p.uri, null, null) } catch (_: Exception) {}
    }

    companion object {
        val FOLDER = Environment.DIRECTORY_DOWNLOADS + "/Sende/"
        val GALLERY = Environment.DIRECTORY_DCIM + "/Sende/"

        fun isPicture(name: String) = mimeOf(name).let { it.startsWith("image/") || it.startsWith("video/") }

        fun mimeOf(name: String): String {
            val ext = name.substringAfterLast('.', "").lowercase()
            if (ext.isEmpty()) return "application/octet-stream"
            return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
    }
}

package com.stavholt.sende

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.Rect
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.widget.Toast
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Photographs pages, makes one PDF, and hands it to the laptop. */
class ScanActivity : Activity() {
    private val pages = ArrayList<Uri>()
    private var shot: Uri? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (state != null) return finish()
        // Google's scanner finds the page's edges and straightens it. Some phones don't have it.
        val options = GmsDocumentScannerOptions.Builder().setGalleryImportAllowed(true).setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF).setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL).build()
        GmsDocumentScanning.getClient(options).getStartScanIntent(this)
            .addOnSuccessListener { try { startIntentSenderForResult(it, SCAN, null, 0, 0, 0) } catch (e: Exception) { photograph() } }
            .addOnFailureListener { photograph() }
    }

    /** The plain way: ordinary photos, one page each. */
    private fun photograph() {
        if (checkSelfPermission(android.Manifest.permission.CAMERA) != android.content.pm.PackageManager.PERMISSION_GRANTED) return requestPermissions(arrayOf(android.Manifest.permission.CAMERA), PHOTO)
        shot = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, ContentValues().apply { put(MediaStore.Images.Media.DISPLAY_NAME, "Scan ${System.currentTimeMillis()}.jpg"); put(MediaStore.Images.Media.RELATIVE_PATH, "DCIM/Sende") })
        @Suppress("DEPRECATION")
        try { startActivityForResult(Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, shot), PHOTO) } catch (e: Exception) { say("This phone has no camera app."); drop(); finish() }
    }

    override fun onRequestPermissionsResult(code: Int, asked: Array<String>, given: IntArray) {
        if (given.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED) photograph() else { say("Sende needs the camera to scan."); finish() }
    }

    private fun drop() { shot?.let { try { contentResolver.delete(it, null, null) } catch (_: Exception) {} }; shot = null }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        if (request == SCAN) {
            val pdf = GmsDocumentScanningResult.fromActivityResultIntent(data)?.pdf
            if (result == RESULT_OK && pdf != null) save { out -> contentResolver.openInputStream(pdf.uri)!!.use { it.copyTo(out) } }
            return finish()
        }
        if (request != PHOTO) return
        if (result == RESULT_OK) shot?.let(pages::add) else drop()
        if (pages.isEmpty()) return finish()
        Sheet(this, "${pages.size} page" + if (pages.size > 1) "s" else "").text("Add another page, or send the PDF to the laptop.")
            .buttons(R.string.add, R.string.done, onSecondary = ::photograph) {
                Thread { makePdf(); runOnUiThread { finish() } }.start()
            }.onClose { finish() }.show()
    }

    private fun makePdf() = save { out ->
        val pdf = PdfDocument()
        for ((i, uri) in pages.withIndex()) {
            val b = ImageDecoder.decodeBitmap(ImageDecoder.createSource(contentResolver, uri)) { d, info, _ ->
                d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val big = maxOf(info.size.width, info.size.height)
                if (big > 2400) d.setTargetSize(info.size.width * 2400 / big, info.size.height * 2400 / big)
            }
            // A4 at 72 dots an inch, the picture as large as it fits.
            val (w, h) = if (b.width > b.height) 842 to 595 else 595 to 842
            val page = pdf.startPage(PdfDocument.PageInfo.Builder(w, h, i + 1).create())
            val f = minOf(w.toFloat() / b.width, h.toFloat() / b.height)
            val x = ((w - b.width * f) / 2).toInt(); val y = ((h - b.height * f) / 2).toInt()
            page.canvas.drawBitmap(b, null, Rect(x, y, x + (b.width * f).toInt(), y + (b.height * f).toInt()), android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG))
            pdf.finishPage(page)
            b.recycle()
        }
        pdf.writeTo(out)
        pdf.close()
    }

    private fun save(write: (java.io.OutputStream) -> Unit) {
        val f = File(getExternalFilesDir("scans"), "Scan " + SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.US).format(Date()) + ".pdf")
        try {
            f.outputStream().use(write)
            Laptop.send(json("scan", "path" to f.path, "name" to f.name))
            runOnUiThread { say(if (Laptop.connected) "Sent to the laptop" else "Saved. It goes to the laptop when it connects.") }
        } catch (e: Exception) { runOnUiThread { say("Couldn't save the PDF: ${e.message}") } }
    }

    private fun say(t: String) = Toast.makeText(this, t, Toast.LENGTH_LONG).show()

    private companion object { const val SCAN = 1; const val PHOTO = 2 }
}

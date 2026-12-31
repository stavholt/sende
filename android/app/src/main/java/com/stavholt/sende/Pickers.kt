package com.stavholt.sende

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.ext.SdkExtensions
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.widget.Toast

/** File pickers for "Send" and helpers for opening received files. */
object Pickers {
    const val REQ_PICK = 41
    const val REQ_FOLDER = 42
    const val REQ_BACKUP = 43

    /** Asks what to send. Files and folders come back through [result]; text goes straight to [onText]. */
    fun choose(activity: Activity, title: CharSequence = activity.getString(R.string.what_to_send), more: (Sheet) -> Unit = {}, onText: (String) -> Unit) {
        Sheet(activity, title)
            .choice(R.drawable.ic_images, R.string.photos_videos) { pickMedia(activity) }
            .choice(R.drawable.ic_file_add, R.string.files) { pickFiles(activity) }
            .choice(R.drawable.ic_folder, R.string.whole_folder) { pickFolder(activity, REQ_FOLDER, null) }
            .choice(R.drawable.ic_text, R.string.text_or_link) { writeText(activity, onText) }
            .also(more)
            .show()
    }

    private fun writeText(activity: Activity, onText: (String) -> Unit) {
        val sheet = Sheet(activity, R.string.text_or_link)
        val field = sheet.field(R.string.text_hint)
        sheet.buttons(R.string.cancel, R.string.add) {
            val text = field.text.toString().trim()
            if (text.isNotEmpty()) onText(text)
        }.show()
    }

    /** Opens the folder picker, starting in the camera folder for [REQ_BACKUP]. */
    fun pickFolder(activity: Activity, request: Int, start: Uri?) {
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        if (start != null) i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, start)
        if (!start(activity, i, request)) Toast.makeText(activity, R.string.no_folder_picker, Toast.LENGTH_LONG).show()
    }

    val cameraFolder: Uri = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:DCIM/Camera")

    /** The folder from a picker result, kept readable for later. */
    fun folder(activity: Activity, data: Intent?): Uri? {
        val tree = data?.data ?: return null
        try {
            activity.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: SecurityException) {}
        return tree
    }

    /** Text shared from another app, such as a link from the browser. */
    fun sharedText(intent: Intent?): String? =
        if (intent?.action == Intent.ACTION_SEND && !intent.hasExtra(Intent.EXTRA_STREAM)) intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.ifEmpty { null } else null

    fun copy(activity: Activity, text: String) {
        activity.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Sende", text))
        // Android 13+ shows its own "copied" message.
        if (Build.VERSION.SDK_INT < 33) Toast.makeText(activity, R.string.copied, Toast.LENGTH_SHORT).show()
    }

    /** Shows text from the other device, with Copy and, for links, Open. */
    fun showText(activity: Activity, text: String) {
        val link = Uri.parse(text).takeIf { (it.scheme == "http" || it.scheme == "https") && text.none(Char::isWhitespace) }
        val sheet = Sheet(activity, R.string.text_or_link).text(text)
        if (link == null) sheet.buttons(null, R.string.copy) { copy(activity, text) }
        else sheet.buttons(R.string.open_link, R.string.copy, onSecondary = {
            try { activity.startActivity(Intent(Intent.ACTION_VIEW, link)) } catch (_: ActivityNotFoundException) {}
        }) { copy(activity, text) }
        sheet.show()
    }

    private fun photoPickerAvailable(): Boolean =
        Build.VERSION.SDK_INT >= 33 ||
            (Build.VERSION.SDK_INT >= 30 && SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R) >= 2)

    private fun pickMedia(activity: Activity) {
        if (photoPickerAvailable()) {
            val i = Intent(MediaStore.ACTION_PICK_IMAGES)
                .putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MediaStore.getPickImagesMaxLimit())
            if (start(activity, i)) return
        }
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        start(activity, i)
    }

    private fun pickFiles(activity: Activity) {
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        start(activity, i)
    }

    @Suppress("DEPRECATION")
    private fun start(activity: Activity, i: Intent, request: Int = REQ_PICK): Boolean = try {
        activity.startActivityForResult(i, request)
        true
    } catch (e: ActivityNotFoundException) {
        false
    }

    /** URIs from a picker result. */
    fun result(data: Intent?): List<Uri> {
        if (data == null) return emptyList()
        val out = mutableListOf<Uri>()
        data.clipData?.let { c -> for (i in 0 until c.itemCount) c.getItemAt(i).uri?.let(out::add) }
        if (out.isEmpty()) data.data?.let(out::add)
        return out
    }

    /** URIs from the Android share sheet (Share → Sende). */
    @Suppress("DEPRECATION")
    fun shared(intent: Intent?): List<Uri>? {
        if (intent == null) return null
        return when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(
                if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else intent.getParcelableExtra(Intent.EXTRA_STREAM)
            )
            Intent.ACTION_SEND_MULTIPLE ->
                (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)) ?: emptyList()
            else -> null
        }
    }

    /** Opens Downloads › Sende in the Files app (or the Downloads list as a fallback). */
    fun openReceivedFolder(activity: Activity) {
        val folder = DocumentsContract.buildDocumentUri(
            "com.android.externalstorage.documents", "primary:" + AndroidBackend.FOLDER.trimEnd('/')
        )
        val tries = listOf(
            Intent(Intent.ACTION_VIEW).setDataAndType(folder, DocumentsContract.Document.MIME_TYPE_DIR)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
            Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS),
        )
        for (i in tries) {
            try {
                activity.startActivity(i)
                return
            } catch (_: Exception) {}
        }
        Toast.makeText(activity, R.string.find_in_downloads, Toast.LENGTH_LONG).show()
    }

    /** Opens one received file in a suitable app. */
    fun openFile(activity: Activity, uri: Uri, name: String) {
        val i = Intent(Intent.ACTION_VIEW).setDataAndType(uri, AndroidBackend.mimeOf(name))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            activity.startActivity(i)
        } catch (e: Exception) {
            openReceivedFolder(activity)
        }
    }
}

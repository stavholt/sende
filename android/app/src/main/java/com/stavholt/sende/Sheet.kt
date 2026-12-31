package com.stavholt.sende

import android.app.Activity
import android.app.Dialog
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/** The design's rounded dialog: title, text, choices and up to two buttons. */
class Sheet(private val activity: Activity, title: CharSequence) {
    constructor(activity: Activity, title: Int) : this(activity, activity.getString(title))

    private val dialog = Dialog(activity, R.style.SheetTheme).apply { setContentView(R.layout.dialog_sheet) }

    init {
        dialog.findViewById<TextView>(R.id.sheetTitle).text = title
        dialog.findViewById<View>(R.id.sheetClose).setOnClickListener { onClose(); close() }
        dialog.setOnCancelListener { onClose() }
        dialog.setOnDismissListener { if (counted) { counted = false; showing-- } }
    }

    private var onClose = {}
    private var counted = false

    /** What closing without choosing means. */
    fun onClose(action: () -> Unit) = apply { onClose = action; dialog.setCanceledOnTouchOutside(false) }

    /** A big number to compare or read out. */
    fun number(value: String) = apply {
        val body = dialog.findViewById<LinearLayout>(R.id.sheetBody)
        body.addView((activity.layoutInflater.inflate(R.layout.sheet_number, body, false) as TextView).apply { text = value })
    }

    /** Takes it away without choosing anything, because the question is no longer there. */
    fun dismiss() { closing = true; if (!activity.isDestroyed) dialog.dismiss() }

    fun text(value: CharSequence) = apply {
        dialog.findViewById<TextView>(R.id.sheetText).apply { text = value; visibility = View.VISIBLE }
    }

    fun choice(icon: Int, label: Int, action: () -> Unit) = choice(icon, activity.getString(label), false, action)

    fun choice(icon: Int, label: CharSequence, chosen: Boolean = false, action: () -> Unit) = apply {
        val body = dialog.findViewById<LinearLayout>(R.id.sheetBody)
        val b = activity.layoutInflater.inflate(R.layout.sheet_choice, body, false) as Button
        b.text = label
        b.setCompoundDrawablesRelativeWithIntrinsicBounds(icon, 0, if (chosen) R.drawable.ic_tick else 0, 0)
        b.isSelected = chosen
        b.setOnClickListener { close(); action() }
        body.addView(b)
    }

    /** A text box. Read it when a button is pressed. */
    fun field(hint: Int): EditText {
        val body = dialog.findViewById<LinearLayout>(R.id.sheetBody)
        val f = activity.layoutInflater.inflate(R.layout.sheet_field, body, false) as EditText
        f.setHint(hint)
        body.addView(f)
        f.requestFocus()
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        return f
    }

    fun buttons(secondary: Int?, primary: Int, danger: Boolean = false, onSecondary: () -> Unit = {}, onPrimary: () -> Unit = {}) = apply {
        dialog.findViewById<View>(R.id.sheetButtons).visibility = View.VISIBLE
        dialog.findViewById<Button>(R.id.sheetSecondary).apply {
            if (secondary == null) visibility = View.GONE else setText(secondary)
            setOnClickListener { close(); onSecondary() }
        }
        dialog.findViewById<Button>(R.id.sheetPrimary).apply {
            setText(primary)
            if (danger) { setBackgroundResource(R.drawable.btn_danger); setTextColor(context.getColor(R.color.danger)) }
            setOnClickListener { close(); onPrimary() }
        }
    }

    private var closing = false

    /** Shrinks back to where it came from. */
    private fun close() {
        if (closing) return
        closing = true
        Motion.genie(dialog.findViewById(R.id.sheet), back = true) { if (!activity.isDestroyed) dialog.dismiss() }
    }

    fun show() {
        val dp = activity.resources.displayMetrics
        val width = minOf(dp.widthPixels - (32 * dp.density).toInt(), (440 * dp.density).toInt())
        dialog.show()
        counted = true
        showing++
        val sheet = dialog.findViewById<View>(R.id.sheet)
        sheet.alpha = 0f
        sheet.post { sheet.alpha = 1f; Motion.genie(sheet, back = false) }
        dialog.window?.setLayout(width, WindowManager.LayoutParams.WRAP_CONTENT)
    }

    companion object {
        /** How many are open. */
        var showing = 0
            private set
    }
}

/** The design's icon for each kind of file. */
fun fileIcon(name: String): Int {
    val mime = AndroidBackend.mimeOf(name)
    return when {
        mime.startsWith("image/") -> R.drawable.ic_image
        mime.startsWith("video/") -> R.drawable.ic_film
        mime.startsWith("audio/") -> R.drawable.ic_music
        name.substringAfterLast('.').lowercase() in setOf("zip", "rar", "7z", "tar", "gz") -> R.drawable.ic_archive
        name.isEmpty() -> R.drawable.ic_folder
        else -> R.drawable.ic_doc
    }
}

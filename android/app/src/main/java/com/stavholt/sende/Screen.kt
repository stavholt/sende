package com.stavholt.sende

import android.app.Activity
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/** Screen fitting shared by every activity. */
object Screen {
    private class Pad(val view: View, val sides: String) {
        val l = view.paddingLeft
        val t = view.paddingTop
        val r = view.paddingRight
        val b = view.paddingBottom

        fun apply(i: Insets) = view.setPadding(
            l + if ('l' in sides) i.left else 0,
            t + if ('t' in sides) i.top else 0,
            r + if ('r' in sides) i.right else 0,
            b + if ('b' in sides) i.bottom else 0,
        )
    }

    /**
     * Draws behind the system bars and camera cutout. Views tagged "inset:ltrb" in the layout get
     * extra padding on those sides, so nothing is ever hidden.
     */
    fun fit(activity: Activity) {
        WindowCompat.setDecorFitsSystemWindows(activity.window, false)
        val root = activity.findViewById<View>(R.id.root)
        val pads = mutableListOf<Pad>()
        fun collect(v: View) {
            (v.tag as? String)?.takeIf { it.startsWith("inset:") }?.let { pads.add(Pad(v, it.removePrefix("inset:"))) }
            if (v is ViewGroup) for (i in 0 until v.childCount) collect(v.getChildAt(i))
        }
        collect(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, w ->
            val i = w.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            pads.forEach { it.apply(i) }
            w
        }
    }

}

/** Sets the text only when it changed, so screen readers aren't told about the same text twice a second. */
fun TextView.put(value: CharSequence) {
    if (text.toString() != value.toString()) text = value
}

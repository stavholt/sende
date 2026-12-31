package com.stavholt.sende

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/** Adds "My laptop" to the home screen of the app. */
object Extras {
    fun addTo(activity: MainActivity) {
        val list = activity.findViewById<LinearLayout>(R.id.moreWays)
        val row = activity.layoutInflater.inflate(R.layout.item_peer, list, false)
        (row as ViewGroup).getChildAt(0).let { (it as ImageView).setImageResource(R.drawable.ic_computer) }
        row.findViewById<TextView>(R.id.name).text = "My laptop"
        row.findViewById<TextView>(R.id.meta).text = "Touchpad, slides and scanning"
        row.setOnClickListener { activity.startActivity(Intent(activity, LaptopActivity::class.java)) }
        list.addView(row, 0)
    }
}

package com.stavholt.sende

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.TextView

/** Shown when every file is finished. The session keeps running until Done, so more files can follow. */
class DoneActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private val watcher = object : Runnable {
        override fun run() {
            val p = Session.progress()
            // Stopped from the notification, or more files are on their way: leave this screen.
            if (!Session.active || p.finished < p.total || Session.server?.offers?.waiting() != null) finish() else handler.postDelayed(this, 500)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_done)
        Screen.fit(this)
        val p = Session.progress()
        val send = Session.mode != Session.Mode.RECEIVE
        val files = resources.getQuantityString(R.plurals.files_count, p.finished, p.finished)
        findViewById<TextView>(R.id.doneTitle).setText(if (send) R.string.all_sent else R.string.all_received)
        findViewById<TextView>(R.id.doneSummary).text = getString(
            if (send) R.string.done_to else R.string.done_from, files, Format.size(p.bytes), Session.clientName(this),
        )
        findViewById<Button>(R.id.donePrimary).apply {
            setText(if (send) R.string.send_more else R.string.open_received)
            setOnClickListener { if (send) Pickers.choose(this@DoneActivity) { Session.addText(it); finish() } else MainActivity.received(this@DoneActivity) }
        }
        celebrate(first = savedInstanceState == null)
        findViewById<Button>(R.id.doneBack).setOnClickListener { finish() }
        findViewById<Button>(R.id.doneFinish).setOnClickListener {
            Session.end(this)
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            finish()
        }
    }

    /** One moment: the card opens, the file flies in along an arc, and the ring becomes a tick. */
    private fun celebrate(first: Boolean) {
        val ring = findViewById<RingCheck>(R.id.doneRing)
        if (!first || !Motion.on) {
            ring.setChecked(animate = false)
            return
        }
        val card = findViewById<View>(R.id.doneCard)
        val mark = findViewById<View>(R.id.doneMark)
        val file = findViewById<ImageView>(R.id.doneFile)
        file.setImageResource(fileIcon(Session.server?.transfers?.lastOrNull()?.name ?: ""))
        card.post {
            Motion.reveal(card, card.width / 2, mark.top + mark.height / 2)
            file.visibility = View.VISIBLE
            val side = if (card.layoutDirection == View.LAYOUT_DIRECTION_RTL) 1 else -1
            Motion.arcIn(file, side * card.width * 0.32f, mark.height * 0.9f) {
                ring.setChecked(animate = true)
                file.animate().alpha(0f).scaleX(0.5f).scaleY(0.5f).setDuration(160).withEndAction { file.visibility = View.GONE; Motion.pulse(mark, 1.12f) }.start()
            }
        }
    }

    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        Motion.touched(e)
        return super.dispatchTouchEvent(e)
    }

    override fun onResume() {
        super.onResume()
        handler.post(watcher)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(watcher)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK) return
        if (requestCode == Pickers.REQ_PICK && Session.addFiles(Pickers.result(data)) > 0) finish()
        if (requestCode == Pickers.REQ_FOLDER) Pickers.folder(this, data)?.let { tree -> Session.addFolder(tree, null) { n -> if (n > 0) finish() } }
    }
}

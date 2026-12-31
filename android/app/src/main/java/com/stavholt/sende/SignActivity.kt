package com.stavholt.sende

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.os.Bundle
import android.util.Base64
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.io.ByteArrayOutputStream
import java.io.File

/** Write with a finger; it appears where the cursor is on the laptop. */
class SignActivity : Activity() {
    private lateinit var paper: Paper
    private val kept get() = File(filesDir, "signature.png")

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // A signature isn't for screenshots or the list of recent apps.
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        fun px(v: Int) = (v * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply { id = R.id.root; orientation = LinearLayout.VERTICAL; setPadding(px(16), px(10), px(16), px(10)); tag = "inset:ltrb" }
        root.addView(TextView(this, null, 0, R.style.Txt_Sub).apply { text = "Sign here. First click in the document on the laptop where it should go." })
        paper = Paper(this).apply { setBackgroundResource(R.drawable.bg_soft); contentDescription = "Paper" }
        root.addView(paper, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = px(8) })
        val row = LinearLayout(this)
        fun add(t: String, style: Int = R.style.Btn, f: () -> Unit) = row.addView(Button(this, null, 0, style).apply { text = t; setOnClickListener { f() } }, LinearLayout.LayoutParams(0, -2, 1f).apply { if (row.childCount > 0) marginStart = px(8) })
        add("Clear") { paper.clear() }
        add("Keep it") { keep() }
        if (kept.exists()) add("Use the kept one") { useKept() }
        add("Insert", R.style.Btn_Primary) { paper.picture()?.let(::send) ?: say("Sign first.") }
        root.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        setContentView(root)
        Screen.fit(this)
    }

    private fun png(b: Bitmap) = ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    private fun send(b: Bitmap) = send(png(b))
    private fun send(b: ByteArray) { if (!Laptop.connected) return say("The laptop isn’t connected."); Laptop.send(json("sign", "png" to Base64.encodeToString(b, Base64.NO_WRAP))); say("Sent to the laptop"); finish() }
    private fun say(t: String) = Toast.makeText(this, t, Toast.LENGTH_SHORT).show()

    private fun finger(title: String, then: () -> Unit) { Approval.ask(this, title, "Only you should use your signature") { if (it) runOnUiThread(then) }; window.decorView.post { startActivity(Intent(this, ApproveActivity::class.java)) } }
    private fun keep() { val b = paper.picture() ?: return say("Sign first."); finger("Keep this signature on the phone?") { kept.writeBytes(png(b)); say("Kept. It needs your fingerprint each time."); recreate() } }
    private fun useKept() = finger("Use your signature?") { if (BitmapFactory.decodeFile(kept.path) != null) send(kept.readBytes()) }

    private class Paper(c: Context) : View(c) {
        private val lines = ArrayList<Path>()
        private val box = RectF()
        private var x = 0f; private var y = 0f
        private val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(18, 28, 84); style = Paint.Style.STROKE; strokeWidth = 2.6f * resources.displayMetrics.density; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
        fun clear() { lines.clear(); box.setEmpty(); invalidate() }
        override fun onDraw(c: Canvas) { super.onDraw(c); for (p in lines) c.drawPath(p, ink) }
        @android.annotation.SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { parent.requestDisallowInterceptTouchEvent(true); lines += Path().apply { moveTo(e.x, e.y); lineTo(e.x + 0.1f, e.y) }; mark(e.x, e.y) }
                MotionEvent.ACTION_MOVE -> { for (i in 0 until e.historySize) to(e.getHistoricalX(i), e.getHistoricalY(i)); to(e.x, e.y) }
                else -> return true
            }
            invalidate(); return true
        }
        private fun to(nx: Float, ny: Float) { lines.lastOrNull()?.quadTo(x, y, (x + nx) / 2, (y + ny) / 2); mark(nx, ny) }
        private fun mark(nx: Float, ny: Float) { x = nx; y = ny; if (box.isEmpty) box.set(nx, ny, nx + 1, ny + 1) else box.union(nx, ny) }
        /** Only the ink, without background and empty edges. */
        fun picture(): Bitmap? {
            if (lines.isEmpty() || box.width() < 20) return null
            val m = ink.strokeWidth * 2
            val b = Bitmap.createBitmap((box.width() + 2 * m).toInt().coerceIn(1, 4000), (box.height() + 2 * m).toInt().coerceIn(1, 4000), Bitmap.Config.ARGB_8888)
            Canvas(b).run { translate(m - box.left, m - box.top); for (p in lines) drawPath(p, ink) }
            return b
        }
    }
}

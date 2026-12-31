package com.stavholt.sende

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.Editable
import android.text.SpannableString
import android.text.Spanned
import android.text.TextPaint
import android.text.TextWatcher
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.Switch
import android.widget.TextView
import kotlin.math.abs

/** The phone as microphone, touchpad, keyboard, pointer and remote for the laptop. */
class LaptopActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var words: TextView
    private lateinit var row: LinearLayout
    private lateinit var talk: Button
    private lateinit var command: Button
    private lateinit var keyboard: EditText
    private lateinit var pad: Pad
    private val handler = Handler(Looper.getMainLooper())
    private val voice by lazy { Talk { t -> runOnUiThread { stopTalking(null); words.text = t } } }
    private var mode = "type"
    private var latched = false
    private var downAt = 0L
    private var pointing = false
    private var wasConnected: Boolean? = null
    private val ticker = object : Runnable {
        override fun run() {
            val on = Laptop.connected
            if (on != wasConnected) { wasConnected = on; if (on) greet(); show() }
            if (voice.listening) button().alpha = 0.72f + 0.28f * minOf(1f, voice.level * 5)
            handler.postDelayed(this, if (voice.listening) 80 else 400)
        }
    }
    private fun px(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val root = LinearLayout(this).apply { id = R.id.root; orientation = LinearLayout.VERTICAL; setPadding(px(16), px(10), px(16), px(10)); tag = "inset:ltrb" }
        fun label(t: String, style: Int) = TextView(this, null, 0, style).apply { text = t }
        root.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(label("My laptop", R.style.Txt_H2), LinearLayout.LayoutParams(0, -2, 1f))
            status = label("", R.style.Txt_Name).also(::addView)
        })
        pad = Pad(this).apply { setBackgroundResource(R.drawable.bg_soft); contentDescription = "Touchpad" }
        root.addView(pad, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = px(8) })
        row = LinearLayout(this).also { root.addView(it, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) }) }

        words = TextView(this, null, 0, R.style.Txt).apply { textSize = 16f; maxLines = 4; minLines = 2; movementMethod = LinkMovementMethod.getInstance(); setPadding(px(4), px(8), px(4), px(4)) }
        root.addView(words, LinearLayout.LayoutParams(-1, -2))
        val say = LinearLayout(this).apply { isBaselineAligned = false }
        talk = Button(this, null, 0, R.style.Btn_Primary).apply { text = "Hold to talk"; minHeight = px(76); textSize = 18f }
        command = Button(this, null, 0, R.style.Btn).apply { text = "Command"; minHeight = px(76) }
        say.addView(talk, LinearLayout.LayoutParams(0, -2, 2.2f)); say.addView(command, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(8) })
        root.addView(say, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(4) })
        hold(talk, "type"); hold(command, "command")

        keyboard = typing().apply { visibility = View.GONE }
        root.addView(keyboard, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        val more = LinearLayout(this)
        fun add(t: String, f: () -> Unit) = Button(this, null, 0, R.style.Btn).apply { text = t; setOnClickListener { f() } }.also { more.addView(it, LinearLayout.LayoutParams(-2, -2).apply { if (more.childCount > 0) marginStart = px(8) }) }
        fun key(k: String): () -> Unit = { pad("key", "key" to k) }
        add("Keyboard") { keyboard.visibility = if (keyboard.visibility == View.GONE) View.VISIBLE else View.GONE; val im = getSystemService(InputMethodManager::class.java); if (keyboard.visibility == View.VISIBLE) { keyboard.requestFocus(); im.showSoftInput(keyboard, 0) } else im.hideSoftInputFromWindow(keyboard.windowToken, 0) }
        point(add("Point") {}.apply { contentDescription = "Hold to point at the screen" })
        add("Sign") { startActivity(Intent(this, SignActivity::class.java)) }
        add("Click") { pad("click", "right" to false) }; add("Right click") { pad("click", "right" to true) }
        add("Esc", key("Escape")); add("Vol −", key("VolumeDown")); add("Vol +", key("VolumeUp")); add("Lock") { pad("lock") }
        add("Scan") { startActivity(Intent(this, ScanActivity::class.java)) }; add("Stickers") { startActivity(Intent(this, StickersActivity::class.java)) }
        add("Security") { startActivity(Intent(this, SafetyActivity::class.java)) }; add("Settings") { settings() }
        root.addView(HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false; addView(more) }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        setContentView(root)
        Screen.fit(this)
        if (state == null) tapped(intent)
    }
    override fun onNewIntent(i: Intent) { super.onNewIntent(i); setIntent(i); tapped(i) }
    /** A sticker asked for it. */
    private fun tapped(i: Intent) { if (i.getBooleanExtra("talk", false)) { i.removeExtra("talk"); handler.postDelayed({ if (!voice.listening && !isFinishing) { latched = true; startTalking("type") } }, 400) } }

    // ------------------------------------------------------------ talking

    private fun button() = if (mode == "type") talk else command

    /** Held: listens until it's let go. Tapped: listens until the next tap. */
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private fun hold(b: Button, m: String) {
        b.setOnTouchListener { v, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    v.isPressed = true; downAt = SystemClock.uptimeMillis()
                    if (voice.listening) { if (latched) { stopTalking(mode); downAt = 0 } } else { latched = false; startTalking(m) }
                }
                MotionEvent.ACTION_UP -> { v.isPressed = false; touched = true; v.performClick(); touched = false; if (voice.listening && downAt > 0) { if (SystemClock.uptimeMillis() - downAt < 350) { latched = true; show() } else if (!latched) stopTalking(mode) } }
                MotionEvent.ACTION_CANCEL -> { v.isPressed = false; if (!latched) stopTalking(null) }
            }
            true
        }
        // For people who use the phone with a screen reader, a click does the same as a tap.
        b.setOnClickListener { if (!touched) { if (voice.listening) stopTalking(mode) else { latched = true; startTalking(m) } } }
    }
    private var touched = false

    private fun startTalking(m: String) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { latched = false; return requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 5) }
        mode = m
        voice.start()
        if (voice.listening) { button().performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); Desk.said("listening") }
        show(); handler.removeCallbacks(ticker); handler.post(ticker)
    }
    private fun stopTalking(m: String?) { if (voice.listening) { voice.stop(m); Desk.said(if (m == null) "" else "writing") }; latched = false; talk.alpha = 1f; command.alpha = 1f; show() }

    private fun show() {
        val on = Laptop.connected
        status.text = if (on) "Encrypted" else "Not connected"
        status.setTextColor(getColor(if (on) R.color.green else R.color.muted))
        val l = voice.listening
        talk.text = if (l && mode == "type") if (latched) "Tap when done" else "Listening…" else "Hold to talk"
        command.text = if (l && mode == "command") if (latched) "Tap when done" else "Listening…" else "Command"
        row.removeAllViews()
        for ((i, b) in Desk.row.withIndex()) row.addView(Button(this, null, 0, R.style.Btn).apply { text = b.label; maxLines = 1; setPadding(px(4), paddingTop, px(4), paddingBottom); contentDescription = "${b.label}, ${Desk.set}"; setOnClickListener { pad("button", "n" to i, "label" to b.label) } }, LinearLayout.LayoutParams(0, -2, 1f).apply { if (i > 0) marginStart = px(6) })
        words.setTextColor(getColor(if (Desk.state == "text") R.color.text else R.color.muted))
        words.text = when {
            !on -> "Open Sende on the laptop."
            Desk.padProblem.isNotEmpty() && Desk.realPad(this) -> "The new touchpad doesn’t work here: ${Desk.padProblem} The usual one is used."
            l -> if (mode == "type") "Speak. The text goes where the cursor is on the laptop." else "Say what to do, such as “open Chrome” or “remind me at 5 to call Ali”."
            Desk.state == "writing" -> "Writing…"
            Desk.state == "text" && Desk.text.isNotEmpty() -> tappable(Desk.text)
            Desk.text.isNotEmpty() && Desk.state in setOf("done", "error") -> Desk.text
            else -> "Hold to talk, or tap once for long texts."
        }
    }

    /** Every word can be tapped to correct it. */
    private fun tappable(t: String) = SpannableString(t).apply {
        val all = Regex("[\\p{L}\\p{N}][\\p{L}\\p{N}’'.-]*[\\p{L}\\p{N}]|[\\p{L}\\p{N}]").findAll(t).toList()
        for ((i, m) in all.withIndex()) setSpan(object : ClickableSpan() {
            override fun onClick(v: View) = correct(t, m, all.getOrNull(i + 1))
            override fun updateDrawState(p: TextPaint) { p.isUnderlineText = false }
        }, m.range.first, m.range.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    private fun correct(t: String, m: MatchResult, next: MatchResult?) {
        val f = EditText(this).apply { setSingleLine(); setText(m.value); setSelectAllOnFocus(true) }
        val both = CheckBox(this).apply { text = "Also replaces the next word, “${next?.value}”"; visibility = if (next == null) View.GONE else View.VISIBLE }
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(px(20), px(8), px(20), 0); addView(f); addView(both) }
        AlertDialog.Builder(this).setTitle("What’s right?").setMessage("Sende remembers it for the next time.").setView(box).setNegativeButton(R.string.cancel, null).setPositiveButton(R.string.done) { _, _ ->
            val end = if (both.isChecked && next != null) next.range.last + 1 else m.range.last + 1
            val right = f.text.toString().trim()
            if (right.isNotEmpty() && right != t.substring(m.range.first, end)) Laptop.send(json("learn", "heard" to t.substring(m.range.first, end), "write" to right, "from" to m.range.first, "to" to end))
        }.show().plain().window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        // Ready to be typed over.
        f.postDelayed({ f.requestFocus(); f.selectAll() }, 120)
    }

    // ------------------------------------------------------------ pointing at the screen

    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private fun point(b: Button) {
        val m = getSystemService(SensorManager::class.java)
        val s = m.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR)
        if (s == null) { b.visibility = View.GONE; return }
        val r = FloatArray(9); val before = FloatArray(9); val d = FloatArray(3); var first = true; var last = 0L
        val listener = object : SensorEventListener {
            override fun onAccuracyChanged(s: Sensor?, a: Int) {}
            override fun onSensorChanged(e: SensorEvent) {
                SensorManager.getRotationMatrixFromVector(r, e.values)
                if (first) { r.copyInto(before); first = false; return }
                if (e.timestamp - last < 14_000_000) return
                last = e.timestamp
                SensorManager.getAngleChange(d, r, before); r.copyInto(before)
                // Turning left and right, and up and down. A trembling hand isn't a movement.
                if (abs(d[0]) + abs(d[1]) > 0.0008f) pad("dot", "x" to -d[0], "y" to -d[1])
            }
        }
        // A short moment decides between pointing and pushing the row aside.
        val begin = Runnable { b.parent.requestDisallowInterceptTouchEvent(true); b.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); pointing = true; first = true; pad("dot", "on" to true); m.registerListener(listener, s, SensorManager.SENSOR_DELAY_GAME) }
        b.setOnTouchListener { v, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { v.isPressed = true; handler.postDelayed(begin, 140) }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> { v.isPressed = false; handler.removeCallbacks(begin); stopPointing(m, listener) }
            }
            true
        }
        stopPoint = { handler.removeCallbacks(begin); stopPointing(m, listener) }
    }
    private var stopPoint = {}
    private fun stopPointing(m: SensorManager, l: SensorEventListener) { if (!pointing) return; pointing = false; m.unregisterListener(l); pad("dot", "on" to false) }
    override fun onKeyDown(code: Int, e: KeyEvent): Boolean {
        if (pointing && (code == KeyEvent.KEYCODE_VOLUME_DOWN || code == KeyEvent.KEYCODE_VOLUME_UP)) { if (e.repeatCount == 0) pad("key", "key" to if (code == KeyEvent.KEYCODE_VOLUME_DOWN) "PageDown" else "PageUp"); return true }
        return super.onKeyDown(code, e)
    }
    override fun onKeyUp(code: Int, e: KeyEvent) = if (pointing && (code == KeyEvent.KEYCODE_VOLUME_DOWN || code == KeyEvent.KEYCODE_VOLUME_UP)) true else super.onKeyUp(code, e)

    // ------------------------------------------------------------ settings

    private fun settings() {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(px(22), px(10), px(22), 0) }
        box.addView(Switch(this).apply { text = "New touchpad (try it)"; textSize = 16f; minHeight = px(48); isChecked = Desk.realPad(context); setOnCheckedChangeListener { _, on -> Desk.setRealPad(context, on); pad.lift(); greet(); show() } })
        box.addView(TextView(this, null, 0, R.style.Txt_Sub).apply { text = "Windows sees the phone as a real touchpad: three fingers switch windows, two zoom, tap and hold drags. Switch it off to get the usual one back." })
        box.addView(TextView(this, null, 0, R.style.Txt_Name).apply { text = "Speed"; setPadding(0, px(16), 0, 0) })
        box.addView(SeekBar(this).apply { max = 20; progress = (Desk.speed(context) * 10).toInt() - 5; contentDescription = "Speed"; setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener { override fun onProgressChanged(s: SeekBar, p: Int, u: Boolean) { Desk.setSpeed(context, p + 5) }; override fun onStartTrackingTouch(s: SeekBar) {}; override fun onStopTrackingTouch(s: SeekBar) { greet() } }) })
        AlertDialog.Builder(this).setTitle("Touchpad").setView(box).setPositiveButton(R.string.done, null).show().plain()
    }

    /** Tells the laptop that this page is open, so the voice model gets ready and the buttons arrive. */
    private fun greet() { val s = Desk.speed(this); pad("page", "open" to true, "real" to Desk.realPad(this), "w" to (pad.wide * s).toInt(), "h" to (pad.high * s).toInt()) }

    /** What's typed here appears on the laptop at once. */
    private fun typing() = EditText(this, null, 0, R.style.Txt).apply {
        hint = "Type on the laptop"
        setBackgroundResource(R.drawable.bg_field)
        setPadding(32, 24, 32, 24)
        setSingleLine()
        gravity = Gravity.CENTER_VERTICAL
        addTextChangedListener(object : TextWatcher {
            private var before = ""
            override fun beforeTextChanged(s: CharSequence, a: Int, b: Int, c: Int) { before = s.toString() }
            override fun onTextChanged(s: CharSequence, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(e: Editable) {
                val now = e.toString()
                val same = now.commonPrefixWith(before).length
                repeat(before.length - same) { pad("key", "key" to "Backspace") }
                if (now.length > same) pad("type", "text" to now.substring(same))
            }
        })
        setOnEditorActionListener { _, _, _ -> pad("key", "key" to "Enter"); true }
    }

    private fun pad(what: String, vararg p: Pair<String, Any?>) { if (!queue.isShutdown) queue.execute { Laptop.send(json("pad", "do" to what, *p)) } }
    private val queue = java.util.concurrent.Executors.newSingleThreadExecutor()

    override fun onRequestPermissionsResult(code: Int, asked: Array<String>, given: IntArray) { if (code == 5 && given.firstOrNull() != PackageManager.PERMISSION_GRANTED) words.text = "Sende needs the microphone for this." }
    override fun onResume() { super.onResume(); wasConnected = null; Desk.watch { show() }; handler.post(ticker) }
    override fun onPause() { super.onPause(); handler.removeCallbacks(ticker); Desk.watch(null); stopTalking(null); stopPoint(); pad.lift(); pad("page", "open" to false) }
    override fun onDestroy() { queue.shutdown(); super.onDestroy() }

    private inner class Pad(c: Context) : View(c) {
        private var x0 = 0f
        private var y0 = 0f
        private var moved = 0f
        private var fingers = 0
        private var since = 0L
        private val slop = ViewConfiguration.get(c).scaledTouchSlop
        private val perX = 2540f / resources.displayMetrics.xdpi
        private val perY = 2540f / resources.displayMetrics.ydpi
        /** In hundredths of a millimetre. */
        val wide get() = maxOf(2000f, width * perX)
        val high get() = maxOf(2000f, height * perY)
        private var down = false
        private fun center(e: MotionEvent) = (0 until e.pointerCount).map { e.getX(it) }.average().toFloat() to (0 until e.pointerCount).map { e.getY(it) }.average().toFloat()
        private val real get() = Desk.realPad(context) && Desk.padProblem.isEmpty()
        override fun onSizeChanged(w: Int, h: Int, a: Int, b: Int) { super.onSizeChanged(w, h, a, b); if (Desk.realPad(context) && w > 0) greet() }

        /** No finger stays behind on the laptop. */
        fun lift() { if (down) { down = false; pad("fingers", "f" to "0") } }

        override fun onTouchEvent(e: MotionEvent): Boolean {
            if (real) return fingers(e)
            val speed = Desk.speed(context)
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { fingers = 1; moved = 0f; since = e.eventTime; x0 = e.x; y0 = e.y; parent.requestDisallowInterceptTouchEvent(true) }
                MotionEvent.ACTION_POINTER_DOWN -> { fingers = maxOf(fingers, e.pointerCount); center(e).let { x0 = it.first; y0 = it.second } }
                MotionEvent.ACTION_POINTER_UP -> { fingers = maxOf(fingers, 2); x0 = Float.NaN }
                MotionEvent.ACTION_MOVE -> {
                    val (x, y) = center(e)
                    if (!x0.isNaN()) {
                        val dx = x - x0; val dy = y - y0
                        moved += abs(dx) + abs(dy)
                        if (moved > slop) if (fingers >= 2) pad("scroll", "dy" to dy) else {
                            // Quick strokes go further, slow ones stay exact.
                            val f = (0.9f + minOf(2.2f, (abs(dx) + abs(dy)) / 14f)) / resources.displayMetrics.density * 1.6f * speed
                            pad("move", "dx" to dx * f, "dy" to dy * f)
                        }
                    }
                    x0 = x; y0 = y
                }
                MotionEvent.ACTION_UP -> if (moved <= slop && e.eventTime - since < 400) { performClick(); pad("click", "right" to (fingers >= 2)) }
            }
            return true
        }

        /** Every finger as it is. Windows makes the gestures. */
        private fun fingers(e: MotionEvent): Boolean {
            if (e.actionMasked == MotionEvent.ACTION_DOWN) parent.requestDisallowInterceptTouchEvent(true)
            val s = Desk.speed(context)
            val gone = if (e.actionMasked == MotionEvent.ACTION_POINTER_UP || e.actionMasked == MotionEvent.ACTION_UP) e.actionIndex else -1
            val all = if (e.actionMasked == MotionEvent.ACTION_CANCEL) emptyList() else (0 until e.pointerCount).filter { it != gone }.take(5)
            down = all.isNotEmpty()
            pad("fingers", "f" to buildString { append(all.size); for (i in all) append(' ').append(e.getPointerId(i)).append(' ').append((e.getX(i) * perX * s).toInt()).append(' ').append((e.getY(i) * perY * s).toInt()) })
            return true
        }
        override fun performClick(): Boolean { super.performClick(); return true }
    }
}

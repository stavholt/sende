package com.stavholt.sende

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** What the laptop told this phone: the buttons for the program in front, and what became of the last words. */
object Desk {
    class Button(val label: String)
    var set = ""
        private set
    var row: List<Button> = emptyList()
        private set
    /** "", writing, text, done or error */
    var state = ""
        private set
    var text = ""
        private set
    var starts: List<Pair<String, String>> = emptyList()
        private set
    var padProblem = ""
        private set
    private val main = Handler(Looper.getMainLooper())
    private var seen: (() -> Unit)? = null

    fun watch(f: (() -> Unit)?) { seen = f }
    private fun change(f: () -> Unit) = main.post { f(); seen?.invoke() }

    fun row(j: JSONObject) = change { set = j.optString("name"); row = j.getJSONArray("list").let { a -> (0 until a.length()).map { Button(a.getString(it)) } } }
    fun heard(j: JSONObject) = change { state = j.optString("state"); if (j.has("text")) text = j.getString("text") }
    fun starts(a: JSONArray) = change { starts = (0 until a.length()).map { a.getJSONObject(it).run { getString("id") to getString("name") } } }
    fun pad(problem: String) = change { padProblem = problem }
    fun said(s: String) = change { state = s }

    // What the user chose here.
    private fun prefs(c: Context) = c.getSharedPreferences("desk", Context.MODE_PRIVATE)
    fun realPad(c: Context) = prefs(c).getBoolean("realPad", false)
    fun setRealPad(c: Context, on: Boolean) { padProblem = ""; prefs(c).edit().putBoolean("realPad", on).apply() }
    fun speed(c: Context) = prefs(c).getInt("speed", 10).coerceIn(5, 25) / 10f
    fun setSpeed(c: Context, tenths: Int) = prefs(c).edit().putInt("speed", tenths).apply()
}

/** Sends what the microphone hears to the laptop while the user holds the button. Nothing is stored on the phone. */
class Talk(private val failed: (String) -> Unit) {
    @Volatile private var on = false
    @Volatile var level = 0f
        private set
    private var thread: Thread? = null
    val listening get() = on

    @SuppressLint("MissingPermission") // the page asks first
    fun start() {
        if (on) return
        if (!Laptop.connected) return failed("The laptop isn’t connected.")
        val least = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val mic = try { AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(least * 4, 16000)) } catch (e: Exception) { return failed("The microphone isn’t available.") }
        if (mic.state != AudioRecord.STATE_INITIALIZED) { mic.release(); return failed("The microphone isn’t available.") }
        on = true
        Laptop.send(json("voice", "do" to "start"))
        thread = Thread({
            val b = ShortArray(RATE / 10); val bytes = ByteArray(b.size * 2)
            try {
                mic.startRecording()
                val until = System.currentTimeMillis() + LONGEST
                while (on && System.currentTimeMillis() < until) {
                    val n = mic.read(b, 0, b.size)
                    if (n <= 0) break
                    var top = 0
                    for (i in 0 until n) { val v = b[i].toInt(); bytes[i * 2] = v.toByte(); bytes[i * 2 + 1] = (v shr 8).toByte(); top = maxOf(top, kotlin.math.abs(v)) }
                    level = top / 32768f
                    Laptop.send(json("voice", "do" to "sound", "pcm" to Base64.encodeToString(bytes, 0, n * 2, Base64.NO_WRAP)))
                }
            } catch (e: IllegalStateException) { failed("Another app is using the microphone.") } finally { try { mic.stop() } catch (_: IllegalStateException) {}; mic.release(); level = 0f; bytes.fill(0); b.fill(0) }
        }, "sende-talk").apply { start() }
    }

    /** mode: type, or command. Null throws away what was said. */
    fun stop(mode: String?) {
        if (!on) return
        on = false
        val t = thread; thread = null
        // The last piece has to be on its way before the end is told.
        Thread { t?.join(1500); Laptop.send(json("voice", "do" to if (mode == null) "cancel" else "end", "mode" to mode)) }.start()
    }
    private companion object { const val RATE = 16000; const val LONGEST = 20 * 60_000L }
}

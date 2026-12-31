package com.stavholt.sende

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.security.SecureRandom

/** Buttons in ordinary letters, like everywhere else in Sende. */
fun AlertDialog.plain() = apply { for (b in listOf(AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE)) getButton(b)?.isAllCaps = false }

/** What each of the user's stickers starts. On the sticker itself is only a number that means nothing to anyone else. */
object Stickers {
    class One(val id: String, val action: String, val arg: String, val name: String)
    private fun prefs(c: Context) = c.getSharedPreferences("stickers", Context.MODE_PRIVATE)
    fun all(c: Context) = prefs(c).all.mapNotNull { (id, v) -> try { JSONObject(v as String).run { One(id, getString("action"), optString("arg"), getString("name")) } } catch (e: Exception) { null } }.sortedBy { it.name }
    fun find(c: Context, id: String) = all(c).firstOrNull { it.id == id }
    fun put(c: Context, s: One) = prefs(c).edit().putString(s.id, JSONObject().put("action", s.action).put("arg", s.arg).put("name", s.name).toString()).apply()
    fun remove(c: Context, id: String) = prefs(c).edit().remove(id).apply()
    fun number() = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
}

/** Android opens this when the unlocked phone touches one of the stickers. */
class TapActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val id = intent?.data?.takeIf { it.scheme == "sende" && it.host == "tap" }?.lastPathSegment
        val s = id?.let { Stickers.find(this, it) }
        fun say(t: String) = Toast.makeText(this, t, Toast.LENGTH_SHORT).show()
        when {
            s == null -> say("Sende on this phone doesn’t know this sticker.")
            s.action == "talk" -> startActivity(Intent(this, LaptopActivity::class.java).putExtra("talk", true).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
            !Laptop.connected -> say("The laptop isn’t connected.")
            else -> { Laptop.send(json("start", "action" to s.action, "arg" to s.arg)); say(s.name) }
        }
        finish()
    }
}

class StickersActivity : Activity() {
    private lateinit var root: LinearLayout
    private var writing: Stickers.One? = null
    private var wait: AlertDialog? = null
    private val nfc by lazy { NfcAdapter.getDefaultAdapter(this) }
    private fun px(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(px(16), px(12), px(16), px(24)) }
        setContentView(ScrollView(this).apply { id = R.id.root; tag = "inset:ltrb"; addView(root) })
        Screen.fit(this)
    }
    override fun onResume() { super.onResume(); fill() }
    override fun onPause() { super.onPause(); stop() }

    private fun label(t: String, style: Int, top: Int = 0) = root.addView(TextView(this, null, 0, style).apply { text = t }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(top) })
    private fun button(t: String, f: (View) -> Unit) = root.addView(Button(this, null, 0, R.style.Btn).apply { text = t; setOnClickListener(f) }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })

    private fun fill() {
        root.removeAllViews()
        label("Stickers", R.style.Txt_H1)
        label("Touch the phone to an NFC sticker, and the laptop does what you chose. Any NTAG213 sticker works.", R.style.Txt_Sub, 6)
        if (nfc == null) return label("This phone has no NFC.", R.style.Txt_Name, 16)
        if (nfc?.isEnabled == false) button("Turn on NFC") { startActivity(Intent(Settings.ACTION_NFC_SETTINGS)) }
        button("New sticker") { choose() }
        for (s in Stickers.all(this)) button(s.name) { Sheet(this, s.name).text("The sticker stays as it is, but it doesn’t start anything any more.").buttons(R.string.cancel, R.string.remove_it, danger = true) { Stickers.remove(this, s.id); fill() }.show() }
    }

    private fun choose() {
        val list = listOf("talk" to "Talk to type") + Desk.starts
        if (list.size == 1) Toast.makeText(this, "Connect the laptop to see everything.", Toast.LENGTH_SHORT).show()
        AlertDialog.Builder(this).setTitle("What should it start?").setItems(list.map { it.second }.toTypedArray()) { _, i ->
            val (action, name) = list[i]
            if (action != "open" && action != "phrase") return@setItems write(Stickers.One(Stickers.number(), action, "", name))
            val f = EditText(this).apply { hint = if (action == "open") "Program, such as Word" else "Name of the phrase"; setSingleLine() }
            AlertDialog.Builder(this).setTitle(name).setView(f).setNegativeButton(R.string.cancel, null).setPositiveButton(R.string.done) { _, _ -> val t = f.text.toString().trim(); if (t.isNotEmpty()) write(Stickers.One(Stickers.number(), action, t, "$name: $t")) }.show().plain()
        }.show()
    }

    private fun write(s: Stickers.One) {
        writing = s
        wait = AlertDialog.Builder(this).setTitle("Hold the phone to the sticker").setMessage("What was on it before is replaced.").setNegativeButton(R.string.cancel, null).setOnDismissListener { stop() }.show().plain()
        nfc?.enableReaderMode(this, { tag ->
            val m = NdefMessage(arrayOf(NdefRecord.createUri("sende://tap/${s.id}"), NdefRecord.createApplicationRecord(packageName)))
            val why = try {
                val n = Ndef.get(tag)
                if (n != null) n.use { it.connect(); if (!it.isWritable) "This sticker can’t be changed." else if (it.maxSize < m.byteArrayLength) "This sticker is too small." else { it.writeNdefMessage(m); "" } }
                else NdefFormatable.get(tag)?.use { it.connect(); it.format(m); "" } ?: "This sticker isn’t the right kind."
            } catch (e: Exception) { "It moved too early. Hold the phone still and try again." }
            runOnUiThread { if (why.isEmpty()) { Stickers.put(this, s); wait?.dismiss(); fill() }; Toast.makeText(this, why.ifEmpty { "The sticker is ready" }, Toast.LENGTH_LONG).show() }
        }, NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V, null)
    }
    private fun stop() { writing = null; nfc?.disableReaderMode(this); wait = null }
}

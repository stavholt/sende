package com.stavholt.sende

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.service.quicksettings.TileService
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import java.text.DateFormat
import java.util.Date

/** Ends everything at once. */
object Emergency {
    /** True when the phone's debugging is off too, so that nothing on the laptop can come back in. */
    fun stop(c: Context): Boolean {
        Guard.stop(c)
        SecureLink.stop()
        Laptop.end()
        // Works only if Sende on the laptop was allowed to give this right, and the phone's maker lets it.
        for (k in listOf("adb_wifi_enabled", Settings.Global.ADB_ENABLED)) try { Settings.Global.putInt(c.contentResolver, k, 0) } catch (_: SecurityException) {}
        return Settings.Global.getInt(c.contentResolver, Settings.Global.ADB_ENABLED, 0) == 0
    }
}

/** What the laptop may do, what it did, and the button that ends it. */
class SafetyActivity : Activity() {
    private lateinit var root: LinearLayout
    private fun px(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(px(16), px(12), px(16), px(24)) }
        setContentView(ScrollView(this).apply { id = R.id.root; tag = "inset:ltrb"; addView(root) })
        Screen.fit(this)
        if (intent.getBooleanExtra(STOP, false)) ask()
    }
    override fun onNewIntent(i: Intent) { super.onNewIntent(i); if (i.getBooleanExtra(STOP, false)) ask() }
    override fun onResume() { super.onResume(); fill() }

    private fun label(t: String, style: Int, top: Int = 0) = TextView(this, null, 0, style).apply { text = t }.also { root.addView(it, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(top) }) }
    private fun button(t: String, danger: Boolean = false, action: () -> Unit) = Button(this, null, 0, R.style.Btn).apply { text = t; if (danger) { setBackgroundResource(R.drawable.btn_danger); setTextColor(getColor(R.color.danger)) }; setOnClickListener { action() } }
        .also { root.addView(it, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12) }) }

    private fun fill() {
        root.removeAllViews()
        val stopped = Guard.stopped(this)
        label("Security", R.style.Txt_H1)
        label(when {
            stopped -> "You stopped the laptop. It can’t connect until you allow it again."
            Guard.laptop(this) == null -> "No laptop is paired. Open Sende on the laptop."
            Laptop.connected -> "Your laptop “${Guard.laptopName(this)}” is connected, encrypted."
            else -> "Paired with your laptop “${Guard.laptopName(this)}”. It isn’t connected now."
        }, R.style.Txt_Name, 6)
        if (stopped) button("Allow a laptop again") { finger("Allow a laptop again?", "The next one you set up can pair") { Guard.allowNew(this); fill() } }
        else button("Stop the laptop now", danger = true, action = ::ask)

        label("Ask for my fingerprint first", R.style.Txt_H2, 26)
        for ((group, name) in Guard.GROUPS) root.addView(Switch(this).apply {
            text = name.replaceFirstChar { it.uppercase() }; textSize = 16f; typeface = resources.getFont(R.font.manrope); setTextColor(getColor(R.color.text)); gravity = Gravity.CENTER_VERTICAL; minHeight = px(52); isChecked = Guard.asks(this@SafetyActivity, group)
            // Less protection needs the user; more doesn't.
            setOnClickListener { val on = isChecked; if (on) Guard.setAsks(this@SafetyActivity, group, true) else { isChecked = true; finger("Turn this off?", "The laptop can then use your $name without asking") { Guard.setAsks(this@SafetyActivity, group, false); fill() } } }
        })
        label("It lasts until the laptop disconnects or is locked.", R.style.Txt_Sub)

        label("What happened", R.style.Txt_H2, 26)
        val all = Guard.history(this).asReversed().take(100)
        val at = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
        label(if (all.isEmpty()) "Nothing yet." else all.joinToString("\n") { "${at.format(Date(it.first))}   ${it.second}" }, R.style.Txt_Sub, 6)
        if (all.isNotEmpty()) button("Clear the list") { Guard.clearHistory(this); fill() }
        if (!stopped && Guard.laptop(this) != null) button("Pair a different laptop") { finger("Pair a different laptop?", "The one paired now loses its access") { SecureLink.stop(); Laptop.end(); Guard.allowNew(this); fill() } }
    }

    private fun ask() {
        Sheet(this, "Stop the laptop?").text("Everything it’s doing on this phone ends, and it can’t connect again until you allow it here.")
            .buttons(R.string.cancel, R.string.stop_laptop, danger = true) { if (Emergency.stop(this)) { fill(); done(true) } else { fill(); done(false) } }.show()
    }

    private fun done(all: Boolean) {
        if (all) return Sheet(this, "The laptop is out").text("Its access to this phone is off, including Android’s debugging.").buttons(null, R.string.done).show()
        Sheet(this, "One more step").text("Sende is disconnected. To shut out other programs on the laptop too, turn off USB debugging and Wireless debugging in Developer options.")
            .buttons(R.string.done, R.string.open_settings) { try { startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)) } catch (_: Exception) { startActivity(Intent(Settings.ACTION_SETTINGS)) } }.show()
    }

    private fun finger(title: String, text: String, then: () -> Unit) {
        Approval.ask(this, title, text) { if (it) runOnUiThread(then) }
        window.decorView.post { startActivity(Intent(this, ApproveActivity::class.java)) }
    }

    companion object { const val STOP = "stop" }
}

/** The same button in the phone's quick settings. */
class StopTile : TileService() {
    @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated")
    override fun onClick() {
        val i = Intent(this, SafetyActivity::class.java).putExtra(SafetyActivity.STOP, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val go = Runnable { if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 72, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)) else startActivityAndCollapse(i) }
        if (isLocked) unlockAndRun(go) else go.run()
    }
}

package com.stavholt.sende

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.Button
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import com.stavholt.sende.core.Answer
import com.stavholt.sende.core.Pairing
import com.stavholt.sende.core.Peer

/** "This phone" in Settings: its name, the PIN for senders, and my own devices. */
class PhoneSettings(private val a: Activity) {
    init {
        a.findViewById<View>(R.id.nameBtn).setOnClickListener { rename() }
        a.findViewById<Switch>(R.id.pinSwitch).setOnClickListener { if (Store.senderPin(a).isEmpty()) choosePin() else { Store.setSenderPin(a, ""); draw() } }
        a.findViewById<Switch>(R.id.autoSwitch).setOnClickListener { Store.setAutoAccept(a, !Store.autoAccept(a)); draw() }
        a.findViewById<View>(R.id.mineBtn).setOnClickListener { mine() }
        draw()
    }

    fun draw() {
        a.findViewById<TextView>(R.id.nameSub).text = isolate(Store.deviceName(a))
        val pin = Store.senderPin(a)
        a.findViewById<Switch>(R.id.pinSwitch).isChecked = pin.isNotEmpty()
        a.findViewById<TextView>(R.id.pinSub).text = if (pin.isEmpty()) a.getString(R.string.sender_pin_sub) else a.getString(R.string.sender_pin_on, pin)
        a.findViewById<Switch>(R.id.autoSwitch).isChecked = Store.autoAccept(a)
        val n = Store.paired(a).size
        a.findViewById<Button>(R.id.mineBtn).text = if (n == 0) a.getString(R.string.my_devices) else a.getString(R.string.my_devices_n, n)
    }

    private fun rename() {
        val s = Sheet(a, R.string.phone_name).text(a.getString(R.string.phone_name_explain))
        val f = s.field(R.string.phone_name)
        f.setText(Store.deviceName(a))
        f.minLines = 1
        f.inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_CAP_WORDS
        f.filters = arrayOf(android.text.InputFilter.LengthFilter(40))
        f.setSelection(f.text.length)
        s.buttons(R.string.cancel, R.string.save) { Store.setDeviceName(a, f.text.toString()); draw() }.show()
    }

    private fun choosePin() {
        val s = Sheet(a, R.string.sender_pin).text(a.getString(R.string.sender_pin_choose))
        val f = s.field(R.string.pin_hint).apply { asPin() }
        s.buttons(R.string.cancel, R.string.save, onSecondary = ::draw) {
            val pin = f.text.toString()
            if (pin.length < 4) Toast.makeText(a, R.string.sender_pin_short, Toast.LENGTH_LONG).show() else Store.setSenderPin(a, pin)
            draw()
        }.onClose(::draw).show()
    }

    private fun mine() {
        val list = Store.paired(a)
        val s = Sheet(a, R.string.my_devices).text(a.getString(if (list.isEmpty()) R.string.my_devices_none else R.string.my_devices_remove))
        for (p in list) s.choice(R.drawable.ic_trash, isolate(p.name)) { Store.unpair(a, p.id); draw() }
        s.buttons(null, R.string.done).show()
    }

    /** Both phones show the same number, and both people say yes. */
    fun pair(p: Peer) {
        val main = Handler(Looper.getMainLooper())
        val r = Pairing.Request(p.host, p.port, Store.deviceId(a), Store.deviceName(a))
        val say = { text: Int -> main.post { Toast.makeText(a, a.getString(text, isolate(p.name)), Toast.LENGTH_LONG).show(); draw() } }
        Thread {
            try {
                val number = r.begin()
                main.post {
                    if (a.isDestroyed) return@post
                    val no = { Thread { r.cancel() }.start() }
                    Sheet(a, R.string.pair_title).text(a.getString(R.string.pair_ask, isolate(p.name))).number(number)
                        .buttons(R.string.check_no, R.string.pair_yes, onSecondary = no) {
                            Thread {
                                try {
                                    while (r.answer() == Answer.PENDING) Thread.sleep(500)
                                    if (r.answer() != Answer.ACCEPTED) say(R.string.pair_no) else {
                                        Store.pair(a, r.peerId, r.peerName, r.finish())
                                        say(R.string.paired)
                                    }
                                } catch (e: Exception) { say(R.string.pair_failed) }
                            }.start()
                        }.onClose(no).show()
                }
            } catch (e: Exception) { say(R.string.pair_failed) }
        }.start()
    }
}

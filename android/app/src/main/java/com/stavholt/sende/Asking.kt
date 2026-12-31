package com.stavholt.sende

import android.app.Activity
import android.text.InputFilter
import android.text.InputType
import android.view.Gravity
import android.widget.Toast
import com.stavholt.sende.core.Answer
import com.stavholt.sende.core.Offer
import com.stavholt.sende.core.PeerSender
import com.stavholt.sende.core.RoomLink

/** Every question another device can raise, one at a time. Call [tick] while a screen is showing. */
class Asking(private val activity: Activity, private val onConnect: ((com.stavholt.sende.core.Peer) -> Unit)? = null) {
    private var sheet: Sheet? = null
    private var showing = ""

    fun tick() {
        onScreen = true
        val link = Session.server ?: Nearby.server
        val offer = link?.offers?.waiting()
        val pair = Nearby.pairing?.waiting()
        val room = Session.server as? RoomLink
        val sender = Session.server as? PeerSender
        // Never on top of something the person is doing, except when someone is waiting for an answer.
        val newcomer = if (onConnect != null && !Session.active && (Sheet.showing == 0 || showing.startsWith("near"))) Nearby.newcomer() else null
        val (key, show) = when {
            room?.phase == RoomLink.Phase.CHECK -> "check ${room.check}" to { check(room) }
            offer != null -> "offer ${offer.id}" to { offer(offer) }
            pair != null -> "pair ${pair.id}" to { sheet = numberSheet(R.string.pair_title, activity.getString(R.string.pair_ask, isolate(pair.peerName)), pair.check!!, R.string.pair_yes, { pair.answer = Answer.ACCEPTED; toast(activity.getString(R.string.paired, isolate(pair.peerName))) }) { pair.answer = Answer.DECLINED } }
            sender?.phase == PeerSender.Phase.NEEDS_PIN -> "pin" to { pin(sender.peer.name, sender.wrongPin, { sender.givePin(it) }) { Session.end(activity); activity.finish() } }
            room?.needsPin == true -> "pin" to { pin(room.peerName, room.wrongPin, { room.givePin(it) }) { Session.end(activity); activity.finish() } }
            newcomer != null -> "near ${newcomer.id}" to {
                sheet = Sheet(activity, R.string.nearby_title).text(activity.getString(R.string.nearby_ask, isolate(newcomer.name)))
                    .buttons(R.string.ignore, R.string.connect, onSecondary = { Nearby.settle(newcomer) }) { Nearby.settle(newcomer); onConnect?.invoke(newcomer) }
                    .onClose { Nearby.settle(newcomer) }
            }
            else -> "" to {}
        }
        if (key == showing) return
        sheet?.dismiss()
        sheet = null
        showing = key
        show()
        sheet?.show()
    }

    fun stop() { onScreen = false; sheet?.dismiss(); sheet = null; showing = "" }

    private fun offer(o: Offer) {
        val link = Session.server ?: Nearby.server ?: return
        val ctx = activity
        val names = o.files.take(3).joinToString("\n") { "• " + isolate(it.name) } + if (o.files.size > 3) "\n" + ctx.getString(R.string.and_more, o.files.size - 3) else ""
        val text = buildString {
            append(describe(ctx, o))
            if (o.files.isNotEmpty()) append("\n\n").append(names)
            if (o.open) append("\n\n").append(ctx.getString(R.string.ask_open))
            if (o.mine) append("\n\n").append(ctx.getString(R.string.ask_mine))
        }
        sheet = Sheet(ctx, R.string.ask_title).text(text)
            .buttons(R.string.decline, R.string.accept, onSecondary = { link.offers.answer(o.id, false) }) { link.offers.answer(o.id, true) }
            .onClose { link.offers.answer(o.id, false) }
    }

    private fun check(room: RoomLink) {
        sheet = numberSheet(R.string.check_title, activity.getString(R.string.check_ask, isolate(room.peerName)), room.check, R.string.check_yes, { room.agree(true) }) {
            Session.end(activity)
            activity.finish()
        }
    }

    private fun numberSheet(title: Int, text: String, number: String, yes: Int, onYes: () -> Unit, onNo: () -> Unit) =
        Sheet(activity, title).text(text).number(number).buttons(R.string.check_no, yes, onSecondary = onNo, onPrimary = onYes).onClose(onNo)

    private fun pin(from: String, wrong: Boolean, onPin: (String) -> Unit, onCancel: () -> Unit) {
        val s = Sheet(activity, R.string.pin_title).text(activity.getString(if (wrong) R.string.pin_wrong else R.string.pin_ask, isolate(from)))
        val f = s.field(R.string.pin_hint).apply { asPin() }
        sheet = s.buttons(R.string.cancel, R.string.send_now, onSecondary = onCancel) { showing = "typed"; onPin(f.text.toString()) }.onClose(onCancel)
    }

    private fun toast(t: String) = Toast.makeText(activity, t, Toast.LENGTH_LONG).show()

    companion object {
        /** Someone is looking at Sende. Otherwise questions come as a notification. */
        @Volatile var onScreen = false
            private set

        /** "Ali's phone wants to send 3 files (60 MB)." */
        fun describe(ctx: android.content.Context, o: Offer): String {
            val from = isolate(o.from.ifEmpty { Session.clientLabel(ctx, o.client) })
            val files = if (o.files.isEmpty()) "" else ctx.getString(R.string.ask_files, ctx.resources.getQuantityString(R.plurals.files_count, o.files.size, o.files.size), isolate(Format.size(o.size)))
            return when {
                o.files.isEmpty() -> ctx.getString(R.string.ask_text, from)
                o.texts > 0 -> ctx.getString(R.string.ask_both, from, files)
                else -> ctx.getString(R.string.ask_send, from, files)
            }
        }
    }
}

/** Keeps a name in its own direction, so "Galaxy A15 (2)" isn't scrambled inside Urdu or Arabic. */
fun isolate(name: String) = "\u2068$name\u2069"

fun android.widget.EditText.asPin() {
    inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_NORMAL
    filters = arrayOf(InputFilter.LengthFilter(8))
    minLines = 1
    gravity = Gravity.CENTER
    textSize = 24f
}

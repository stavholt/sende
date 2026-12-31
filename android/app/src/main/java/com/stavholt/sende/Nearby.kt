package com.stavholt.sende

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import com.stavholt.sende.core.Answer
import com.stavholt.sende.core.NearbyMessage
import com.stavholt.sende.core.Offer
import com.stavholt.sende.core.Pairing
import com.stavholt.sende.core.Peer
import com.stavholt.sende.core.Radio
import com.stavholt.sende.core.Rules
import com.stavholt.sende.core.TransferServer
import com.stavholt.sende.core.Visibility
import com.stavholt.sende.core.randomHex

/** What the person chose about who may send to this phone. */
class PhoneRules(private val ctx: Context) : Rules {
    override val senderPin get() = Store.senderPin(ctx)
    override val autoAccept get() = Store.autoAccept(ctx)
    override val open get() = Store.visibility(ctx) == Visibility.EVERYONE
    override fun pairKey(deviceId: String) =
        if (Store.visibility(ctx) == Visibility.HIDDEN) null else Store.paired(ctx).find { it.id == deviceId }?.key
}

/** Finding other phones with Sende on the same Wi-Fi, and being found. Only while Sende is on screen. */
object Nearby {
    private var radio: Radio? = null
    private var multicast: WifiManager.MulticastLock? = null
    private var backend: AndroidBackend? = null
    var server: TransferServer? = null
        private set
    var pairing: Pairing? = null
        private set
    /** Who the next picked files are for. Null means "show the QR code". */
    var target: Peer? = null
    /** Phones the person already said Connect or Ignore to. Asking once is enough. */
    private val settled = HashSet<String>()
    /** Set by the screen that's showing, to open the transfer screen. */
    var onAccepted: (() -> Unit)? = null
    private val main = Handler(Looper.getMainLooper())
    private val stopSoon = Runnable { stop() }

    val peers: List<Peer> get() = radio?.peers().orEmpty()

    /** A phone that just appeared, or null. */
    fun newcomer(): Peer? = peers.firstOrNull { it.id !in settled }

    fun settle(p: Peer) { settled.add(p.id) }

    fun start(context: Context) {
        main.removeCallbacks(stopSoon)
        if (radio != null || Session.active) return
        val app = context.applicationContext
        val sid = randomHex(8)
        val b = AndroidBackend(app, "receive")
        val pair = Pairing(b.deviceId, { Store.deviceName(app) }) { id, name, key -> Store.pair(app, id, name, key) }
        val s = TransferServer(b, "", ByteArray(0), rules = PhoneRules(app), inbox = TransferServer.Inbox(sid, pair))
        Session.keepHistory(app, s, b)
        s.offers.onAnswer = { o -> if (o.answer == Answer.ACCEPTED) main.post { accepted(app, o) } }
        // Socket work must stay off the main thread.
        Thread { try { s.start(0) } catch (_: Exception) {} }.apply { start(); join() }
        val port = s.port
        if (port == 0) return
        val r = Radio(sid, { NearbyMessage.make(sid, port, Store.visibility(app), b.deviceId, Store.deviceName(app), Store.paired(app)) }, { Store.paired(app) })
        backend = b; server = s; pairing = pair; radio = r
        r.start()
        if (BuildConfig.DEBUG) android.util.Log.i("Sende", "nearby $port $sid")
        // Without this, some phones ignore messages meant for everyone on the Wi-Fi.
        multicast = app.getSystemService(WifiManager::class.java).createMulticastLock("Sende:nearby").apply { setReferenceCounted(false); acquire() }
    }

    /** The files are coming: this becomes the running transfer. */
    private fun accepted(app: Context, o: Offer) {
        val s = server ?: return
        val b = backend ?: return
        if (Session.active || s.stopped) return
        server = null
        quiet()
        Session.adopt(app, s, b, o.from)
        onAccepted?.invoke()
    }

    /** Turning the phone or opening another Sende screen shouldn't interrupt anything. */
    fun stopSoon() { main.removeCallbacks(stopSoon); main.postDelayed(stopSoon, 1500) }

    fun stop() {
        main.removeCallbacks(stopSoon)
        val s = server
        server = null
        if (s != null) Thread { s.stop() }.start()
        quiet()
    }

    private fun quiet() {
        radio?.stop()
        radio = null
        backend = null
        pairing = null
        try { multicast?.release() } catch (_: Exception) {}
        multicast = null
    }
}

package com.stavholt.sende

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import android.util.Base64
import com.stavholt.sende.core.Beacon
import com.stavholt.sende.core.CompletionDetector
import com.stavholt.sende.core.HistoryEntry
import com.stavholt.sende.core.Invite
import com.stavholt.sende.core.JoinWatch
import com.stavholt.sende.core.Link
import com.stavholt.sende.core.Peer
import com.stavholt.sende.core.PeerSender
import com.stavholt.sende.core.RoomLink
import com.stavholt.sende.core.State
import com.stavholt.sende.core.TransferServer
import java.security.SecureRandom

/** The one running transfer session: server + Wi-Fi + picked files. Lives as long as the app process. */
object Session {
    /** BOTH is for computers: files and text go either way. */
    enum class Mode(val wire: String) {
        SEND("send"), RECEIVE("receive"), BOTH("both"),
        /** Sending straight to another phone's Sende. */
        DIRECT("send"),
        /** With another device over the internet. */
        ROOM("both"),
    }

    sealed class Net {
        object Off : Net()
        object Starting : Net()
        /** Our own hotspot is up: the other phone joins it, then opens the page. */
        data class Hotspot(val ssid: String, val password: String, val open: Boolean, val ip: String, val fast: Boolean = false) : Net()
        /** Both phones on the same Wi-Fi (or the other phone on this phone's normal hotspot). */
        data class Lan(val ip: String) : Net()
        /** Straight to or from another phone's Sende: nothing to scan. */
        data class Direct(val name: String) : Net()
        object Room : Net()
        data class Failed(val message: Int, val needsLocation: Boolean = false, val lan: Boolean = false) : Net()
    }

    const val PORT = 8775

    @Volatile var mode: Mode? = null
        private set
    @Volatile var net: Net = Net.Off
        private set
    @Volatile var server: Link? = null
        private set
    @Volatile var backend: AndroidBackend? = null
        private set
    @Volatile var pin: String = ""
        private set
    @Volatile var everConnected = false

    @Volatile var completion = CompletionDetector()
        private set

    /** The person's choice: try 5 GHz first. Off when the other phone can't see 5 GHz networks. */
    var wantFast = true

    /** Set after scanning a computer's code, until that computer has connected. */
    var invite: Invite? = null
        private set
    var invitedMs = 0L
        private set

    /** Connect to the computer whose code was scanned. It finds this phone and does the rest. */
    fun meet(ctx: Context, i: Invite) {
        invite = i
        invitedMs = System.currentTimeMillis()
        try { begin(ctx, Mode.BOTH, emptyList(), i) } catch (e: Exception) { invite = null; throw e }
        useLan(ctx)
    }

    private var hotspot: Hotspot? = null
    private var beacon: Beacon? = null
    private var multicast: WifiManager.MulticastLock? = null

    /** Answers the Sende app on a computer that's looking for phones. */
    private fun startBeacon(app: Context, b: AndroidBackend) {
        beacon = Beacon(b.deviceId, b.deviceName, port, invite = invite, pin = pin).also { it.start() }
        // Without this, some phones ignore messages meant for everyone on the Wi-Fi.
        multicast = app.getSystemService(WifiManager::class.java).createMulticastLock("Sende:beacon").apply { setReferenceCounted(false); acquire() }
    }
    private val random = SecureRandom()

    val active: Boolean get() = server != null

    private val port: Int get() = (server as? TransferServer)?.port ?: PORT
    fun url(ip: String) = "http://$ip:$port/?pin=$pin"
    fun address(ip: String) = "http://$ip:$port"

    /** Someone joined this phone's Wi-Fi, so the code for the page can come up by itself. */
    @Volatile var joined = false
        private set

    fun begin(ctx: Context, newMode: Mode, uris: List<Uri>, scanned: Invite? = null) {
        val app = ctx.applicationContext
        end(app)
        invite = scanned
        pin = (100_000 + random.nextInt(900_000)).toString()
        val b = AndroidBackend(app, newMode.wire)
        b.addUris(uris)
        val page = guestPage(app)
        val s = TransferServer(b, pin, page, rules = PhoneRules(app))
        keepHistory(app, s, b)
        // Socket work must stay off the main thread.
        Thread { s.start(PORT) }.apply { start(); join() }
        run(app, s, b, newMode, Net.Off)
        if (newMode == Mode.BOTH) startBeacon(app, b)
    }

    /** Files another phone's Sende is sending, already accepted. */
    fun adopt(app: Context, s: TransferServer, b: AndroidBackend, from: String) {
        end(app)
        run(app, s, b, Mode.RECEIVE, Net.Direct(from))
    }

    fun sendTo(ctx: Context, peer: Peer, uris: List<Uri>, text: String?) {
        val app = ctx.applicationContext
        end(app)
        val b = AndroidBackend(app, Mode.DIRECT.wire)
        b.addUris(uris)
        if (text != null) b.addText(text)
        val s = PeerSender(b, peer, b.deviceId, b.deviceName, if (peer.mine) Store.paired(app).find { it.id == peer.id }?.key else null)
        keepHistory(app, s, b)
        run(app, s, b, Mode.DIRECT, Net.Direct(peer.name))
        s.start()
    }

    val roomsReady: Boolean get() = BuildConfig.ROOMS_URL.isNotEmpty()
    fun roomUrl(code: String) = "${BuildConfig.ROOMS_URL}/#$code"

    fun room(ctx: Context, code: String, create: Boolean) {
        val app = ctx.applicationContext
        end(app)
        val b = AndroidBackend(app, Mode.ROOM.wire)
        val s = RoomLink(BuildConfig.ROOMS_URL.replaceFirst("http", "ws"), code, create, b, b.deviceName, PhoneRules(app))
        keepHistory(app, s, b)
        run(app, s, b, Mode.ROOM, Net.Room)
        s.start()
    }

    fun keepHistory(app: Context, s: Link, b: AndroidBackend) {
        s.offers.onAsk = { o -> if (!Asking.onScreen) TransferService.ask(app, o) }
        s.onDone = { t ->
            val zip = s is TransferServer && t.out && b.outbox().any { it.id == t.fileId && it.files > 0 }
            Store.history(app).add(HistoryEntry(System.currentTimeMillis(), t.savedAs?.name ?: if (zip) "${t.name}.zip" else t.name, t.size, !t.out, clientLabel(app, t.client), t.savedAs?.ref ?: ""))
            if (t.out) b.delivered(t.fileId)
        }
    }

    private fun run(app: Context, s: Link, b: AndroidBackend, newMode: Mode, start: Net) {
        Nearby.stop()
        Thread { b.dropOldParts() }.start()
        backend = b
        server = s
        mode = newMode
        joined = false
        everConnected = false
        completion = CompletionDetector()
        net = start
        app.startForegroundService(Intent(app, TransferService::class.java))
    }

    /** The other phone's page. The font is built in, because that phone may have no internet. */
    private fun guestPage(app: Context): ByteArray {
        val font = Base64.encodeToString(app.assets.open("inter.woff2").use { it.readBytes() }, Base64.NO_WRAP)
        val face = "@font-face{font-family:Inter;src:url(data:font/woff2;base64,$font) format('woff2');font-weight:100 900}"
        return app.assets.open("guest.html").use { it.readBytes().decodeToString() }.replace("/*FONT*/", face).toByteArray()
    }

    data class Progress(val total: Int, val finished: Int, val bytes: Long)

    /** How many files this session has, how many are finished, and the size of the finished ones. */
    fun progress(): Progress {
        val s = server ?: return Progress(0, 0, 0)
        val (outs, ins) = s.transfers.partition { it.out }
        // Every device that started downloading should get every file.
        val phones = maxOf(1, outs.map { it.client }.distinct().size)
        val total = (backend?.outbox()?.size ?: 0) * phones + ins.size
        val finished = (outs + ins).filter { it.state == State.DONE || it.state == State.SKIPPED }
        return Progress(total, finished.size, finished.sumOf { it.size })
    }

    /** "iPhone", "Android phone"... or "3 devices". */
    fun clientName(ctx: Context): String {
        val all = server?.clients ?: return ctx.getString(R.string.other_phone)
        return if (all.size > 1) ctx.resources.getQuantityString(R.plurals.devices, all.size, all.size) else clientLabel(ctx, all.firstOrNull()?.id ?: "")
    }

    /** One device's name. Two of the same kind get a number: "iPhone", "iPhone 2". */
    fun clientLabel(ctx: Context, id: String): String {
        val all = server?.clients ?: return ctx.getString(R.string.other_phone)
        val me = all.firstOrNull { it.id == id } ?: return ctx.getString(R.string.other_phone)
        if (me.name.isNotEmpty()) return me.name
        val kind = kind(ctx, me.agent)
        val n = all.takeWhile { it !== me }.count { kind(ctx, it.agent) == kind }
        return if (n == 0) kind else "$kind ${n + 1}"
    }

    private fun kind(ctx: Context, agent: String): String = when {
        agent.contains("iPhone") -> "iPhone"
        agent.contains("iPad") -> "iPad"
        agent.contains("Android") -> ctx.getString(R.string.android_phone)
        agent.contains("Windows") || agent.contains("Macintosh") || agent.contains("X11") -> ctx.getString(R.string.computer)
        else -> ctx.getString(R.string.other_phone)
    }

    fun addFiles(uris: List<Uri>): Int = backend?.addUris(uris) ?: 0

    fun addText(text: String) { backend?.addText(text) }

    /** Looks through a folder in the background, then reports how many files it added, on the main thread. */
    fun addFolder(tree: Uri, newerThanMs: Long?, done: (Int) -> Unit) {
        val b = backend ?: return
        Thread {
            val n = try { b.addFolder(tree, newerThanMs) } catch (e: Exception) { 0 }
            Handler(Looper.getMainLooper()).post { if (backend === b) done(n) }
        }.start()
    }

    /** Creates this phone's own Wi-Fi. Call while the app is on screen (Android requires it). */
    fun startHotspot(ctx: Context) {
        val app = ctx.applicationContext
        val switching = hotspot != null
        hotspot?.stop()
        hotspot = null
        if (android.os.Build.VERSION.SDK_INT < 33 && !NetUtil.locationOn(app)) {
            net = Net.Failed(R.string.err_location, needsLocation = true)
            return
        }
        net = Net.Starting
        val h = Hotspot(app, Hotspot.kinds(app, wantFast))
        hotspot = h
        val start = { h.start(
            onReady = { info ->
                Thread {
                    var ip: String? = info.ip
                    for (i in 0 until 40) { // the address can take a moment to appear
                        // Phones that stay on a normal Wi-Fi while running the hotspot have two
                        // addresses; skip the normal Wi-Fi one (checked fresh each time).
                        if (ip != null || hotspot !== h) break
                        ip = NetUtil.hotspotAddress(NetUtil.wifiClientAddress(app))
                        if (ip != null) break
                        Thread.sleep(250)
                    }
                    if (hotspot !== h) return@Thread
                    net = if (ip != null) Net.Hotspot(info.ssid, info.password, info.open, ip, info.fast)
                    else Net.Failed(R.string.err_address)
                    if (ip != null) watchForGuest(h, ip)
                }.start()
            },
            onFail = { msg -> if (hotspot === h) net = Net.Failed(msg) },
            onStopped = { if (hotspot === h) net = Net.Failed(R.string.err_turned_off) },
        ) }
        // The old network needs a moment to close before a new one can start.
        if (switching) Handler(Looper.getMainLooper()).postDelayed(start, 900) else start()
    }

    /** For a few minutes, looks for a phone that joined. Runs on the hotspot's own thread. */
    private fun watchForGuest(h: Hotspot, ip: String) {
        joined = false
        val until = System.currentTimeMillis() + 5 * 60_000
        while (hotspot === h && !everConnected && System.currentTimeMillis() < until) {
            if (h.hasGuest || JoinWatch.someoneThere(ip) { a -> try { java.net.InetAddress.getByName(a).isReachable(350) } catch (e: java.io.IOException) { false } }) {
                if (hotspot === h) joined = true
                return
            }
            Thread.sleep(600)
        }
    }

    /** Uses whatever Wi-Fi this phone is already on (or its normal hotspot) instead of creating one. */
    fun useLan(ctx: Context) {
        hotspot?.stop()
        hotspot = null
        val app = ctx.applicationContext
        // With the hotspot on, that's where the other device is.
        val ip = NetUtil.personalHotspot(app) ?: NetUtil.wifiClientAddress(app) ?: NetUtil.hotspotAddress(null)
        net = if (ip != null) Net.Lan(ip)
        else Net.Failed(R.string.err_not_on_wifi, lan = true)
    }

    /** In same-Wi-Fi mode the address can change (Wi-Fi reconnecting after the hotspot stops). */
    fun refreshLan(ctx: Context) {
        val cur = net as? Net.Lan ?: return
        val app = ctx.applicationContext
        val ip = NetUtil.personalHotspot(app) ?: NetUtil.wifiClientAddress(app) ?: NetUtil.hotspotAddress(null) ?: return
        if (ip != cur.ip) net = Net.Lan(ip)
    }

    fun end(ctx: Context) {
        val app = ctx.applicationContext
        hotspot?.stop()
        hotspot = null
        beacon?.stop()
        beacon = null
        try { multicast?.release() } catch (_: Exception) {}
        multicast = null
        val s = server
        server = null
        backend = null
        mode = null
        invite = null
        net = Net.Off
        if (s != null) Thread { s.stop() }.start()
        app.stopService(Intent(app, TransferService::class.java))
    }
}

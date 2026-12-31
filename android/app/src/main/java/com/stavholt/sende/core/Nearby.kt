package com.stavholt.sende.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.util.concurrent.ConcurrentHashMap

/** Who can find this phone. */
enum class Visibility { MINE, EVERYONE, HIDDEN }

/** A device I marked as my own. */
class Paired(val id: String, val name: String, val key: ByteArray)

/**
 * What phones say to the Wi-Fi while Sende is open. With EVERYONE it holds the phone's name. With MINE
 * it holds no name at all, only marks that my own devices can recognise and nobody else can.
 */
object NearbyMessage {
    fun make(sid: String, port: Int, visibility: Visibility, id: String, name: String, mine: List<Paired>): ByteArray? {
        if (visibility == Visibility.HIDDEN || (visibility == Visibility.MINE && mine.isEmpty())) return null
        val j = JSONObject().put("sende", 2).put("sid", sid).put("port", port)
        if (visibility == Visibility.EVERYONE) j.put("id", id).put("name", name)
        if (mine.isNotEmpty()) j.put("marks", JSONArray(mine.take(30).map { mark(it.key, sid, port) }))
        return j.toString().toByteArray()
    }

    private fun mark(key: ByteArray, sid: String, port: Int) = hmac(key, "here|$sid|$port".toByteArray()).hex().take(16)

    /** The phone that said it, or null if it isn't for us or isn't valid. */
    fun read(data: ByteArray, from: String, mySid: String, mine: List<Paired>, nowMs: Long): Peer? {
        if (data.size > 1400) return null
        val j = try { JSONObject(String(data)) } catch (e: JSONException) { return null }
        val sid = j.optString("sid")
        val port = j.optInt("port")
        if (j.optInt("sende") != 2 || sid == mySid || !sid.matches(ID) || port !in 1..65535) return null
        val marks = j.optJSONArray("marks")?.let { a -> (0 until minOf(a.length(), 30)).map { a.optString(it) } }.orEmpty()
        mine.firstOrNull { mark(it.key, sid, port) in marks }?.let { return Peer(sid, it.id, it.name, from, port, true, nowMs) }
        val id = j.optString("id")
        val name = j.optString("name").filter { it >= ' ' }.trim().take(40)
        if (!id.matches(ID) || name.isEmpty()) return null
        return Peer(sid, id, name, from, port, false, nowMs)
    }

    private val ID = Regex("[A-Za-z0-9-]{8,64}")
}

/** Says "I'm here" every few seconds and listens for others doing the same. */
class Radio(private val sid: String, private val message: () -> ByteArray?, private val mine: () -> List<Paired>, private val listenOn: Int = Beacon.PORT, private val targets: () -> List<InetAddress> = ::everyone) {
    private var socket: DatagramSocket? = null
    private val seen = ConcurrentHashMap<String, Peer>()
    val localPort: Int get() = socket?.localPort ?: 0

    /** Newest first; a phone that went quiet drops off. */
    fun peers(): List<Peer> {
        val old = System.currentTimeMillis() - FORGET_MS
        seen.values.removeIf { it.seenMs < old }
        return seen.values.sortedBy { it.name.lowercase() }
    }

    fun start(): Boolean {
        val s = try {
            DatagramSocket(null).apply { reuseAddress = true; broadcast = true; bind(InetSocketAddress(listenOn)) }
        } catch (e: IOException) { return false }
        socket = s
        Thread({
            val buf = ByteArray(1500)
            while (!s.isClosed) try {
                val p = DatagramPacket(buf, buf.size)
                s.receive(p)
                NearbyMessage.read(buf.copyOf(p.length), p.address.hostAddress ?: continue, sid, mine(), System.currentTimeMillis())?.let {
                    // The same phone after reopening Sende replaces its old entry.
                    seen.values.removeIf { o -> o.id == it.id && o.sid != it.sid }
                    if (!seen.containsKey(it.sid) && seen.size < 50) say(s) // a newcomer hears us at once, not seconds later
                    if (seen.containsKey(it.sid) || seen.size < 50) seen[it.sid] = it
                }
            } catch (e: IOException) { if (s.isClosed) break }
        }, "sende-listen").apply { isDaemon = true }.start()
        Thread({
            while (!s.isClosed) {
                say(s)
                try { Thread.sleep(EVERY_MS) } catch (e: InterruptedException) { break }
            }
        }, "sende-say").apply { isDaemon = true }.start()
        return true
    }

    private fun say(s: DatagramSocket) {
        val m = message() ?: return
        for (a in targets()) try { s.send(DatagramPacket(m, m.size, a, if (listenOn == 0) return else listenOn)) } catch (_: IOException) {}
    }

    fun stop() { socket?.close(); socket = null; seen.clear() }

    companion object {
        private const val EVERY_MS = 2500L
        private const val FORGET_MS = 9000L

        fun everyone(): List<InetAddress> = try {
            NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback && !it.isPointToPoint }
                .flatMap { it.interfaceAddresses }.filter { it.address is Inet4Address }.mapNotNull { it.broadcast }.distinct()
        } catch (e: IOException) { emptyList() }
    }
}

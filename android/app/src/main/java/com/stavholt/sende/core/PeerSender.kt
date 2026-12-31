package com.stavholt.sende.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.net.Socket
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong

/** One file inside something that's offered. A folder has many. */
class Piece(val dir: String, val name: String, val size: Long, val mtimeMs: Long, val open: (Long) -> InputStream)

/** Another phone with Sende, found on the same Wi-Fi. */
data class Peer(val sid: String, val id: String, val name: String, val host: String, val port: Int, val mine: Boolean, val seenMs: Long = 0)

/** Sends straight to another phone's Sende: asks first, then uploads what was accepted. More can be added while it runs. */
class PeerSender(
    private val backend: Backend, val peer: Peer, private val myId: String, private val myName: String, private val pairKey: ByteArray?,
    private val retryMs: Long = 2000, private val retries: Int = 30,
) : Link {
    enum class Phase { ASKING, NEEDS_PIN, SENDING, IDLE, DECLINED, HIDDEN, LOST }

    override val transfers: MutableList<Transfer> = CopyOnWriteArrayList()
    override val received: MutableList<TextItem> = CopyOnWriteArrayList()
    override val clients: MutableList<Client> = CopyOnWriteArrayList(listOf(Client(CLIENT).apply { name = peer.name }))
    override val totalBytes = AtomicLong()
    override val offers = Offers()
    override var onDone: ((Transfer) -> Unit)? = null
    @Volatile override var lastClientMs = 0L
        private set
    @Volatile var phase = Phase.ASKING
        private set
    /** The PIN that was typed didn't work. */
    @Volatile var wrongPin = false
        private set
    @Volatile private var pin = ""
    @Volatile private var stopped = false
    private val sockets: MutableSet<Socket> = ConcurrentHashMap.newKeySet()
    private val handled = HashSet<String>()
    private val me = randomHex(12)

    fun start() = apply { Thread(::run, "sende-send").apply { isDaemon = true }.start() }

    fun givePin(p: String) { pin = p; wrongPin = false; phase = Phase.ASKING }

    /** Asks again for whatever didn't get there. */
    fun retry() {
        for (t in transfers) if (t.state == State.FAILED) { transfers.remove(t); synchronized(handled) { handled.remove(t.fileId) } }
        phase = Phase.ASKING
    }

    override fun stop() {
        stopped = true
        for (s in sockets) try { s.close() } catch (_: IOException) {}
    }

    private fun call(method: String, path: String, params: Map<String, String> = emptyMap(), body: InputStream? = null, length: Long = 0, onBytes: (Int) -> Unit = {}): JSONObject {
        var mine: Socket? = null
        try {
            return MiniHttp.call(peer.host, peer.port, method, path, params + ("c" to me), body, length, { mine = it; sockets.add(it); if (stopped) it.close() }, onBytes)
                .also { lastClientMs = System.currentTimeMillis() }
        } finally { mine?.let { sockets.remove(it) } }
    }

    /** Tries again after a dropped connection, but not when the other phone says no. */
    private fun <T> again(work: () -> T): T {
        var n = 0
        while (true) {
            try { return work() } catch (e: IOException) {
                if (stopped || ++n > retries) throw e
                Thread.sleep(retryMs)
            }
        }
    }

    private fun run() {
        while (!stopped) {
            val (items, texts) = synchronized(handled) { backend.outbox().filter { it.id !in handled } to backend.texts().filter { it.id !in handled } }
            if (items.isEmpty() && texts.isEmpty()) {
                if (phase == Phase.SENDING || phase == Phase.ASKING && handled.isNotEmpty()) phase = Phase.IDLE
                Thread.sleep(250)
                if (phase == Phase.IDLE) lastClientMs = System.currentTimeMillis()
                continue
            }
            synchronized(handled) { handled += items.map { it.id } + texts.map { it.id } }
            val rows = items.map { f -> Transfer("$CLIENT|${f.id}", f.name, f.size, out = true, client = CLIENT, fileId = f.id) }
            transfers.addAll(rows)
            try { batch(items, rows, texts) } catch (e: Exception) {
                if (stopped) return
                for (t in rows) if (t.state == State.ACTIVE) t.state = State.FAILED
                phase = when {
                    e is Declined -> Phase.DECLINED
                    e is MiniHttp.Refused && e.json.optString("error") == HIDDEN -> Phase.HIDDEN
                    else -> Phase.LOST
                }
            }
        }
    }

    private class Declined : Exception()

    /** Why the last file failed, for finding problems. */
    @Volatile var problem: Exception? = null
        private set

    private fun failed(t: Transfer, e: Exception) { problem = e; t.state = State.FAILED }

    private fun batch(items: List<OutFile>, rows: List<Transfer>, texts: List<TextItem>) {
        phase = Phase.ASKING
        val pieces = items.map { backend.pieces(it) }
        val files = JSONArray()
        for (p in pieces.flatten()) files.put(JSONObject().put("n", p.name).put("d", p.dir).put("s", p.size))
        val body = JSONObject().put("files", files).put("texts", texts.size).toString().toByteArray()
        val offer = ask(body)
        while (!stopped) {
            val a = again { call("GET", "/api/offer/$offer") }.getString("answer")
            if (a == Answer.ACCEPTED.name) break
            if (a != Answer.PENDING.name) throw Declined()
            Thread.sleep(500)
        }
        phase = Phase.SENDING
        for (t in texts) again { t.text.toByteArray().let { call("POST", "/api/text", mapOf("o" to offer), it.inputStream(), it.size.toLong()) } }
        items.forEachIndexed { i, _ ->
            val t = rows[i]
            try {
                var skipped = 0
                for (p in pieces[i]) if (!upload(offer, p, t)) skipped++
                t.bytes.set(t.size)
                val all = skipped == pieces[i].size && skipped > 0
                t.state = if (all) State.SKIPPED else State.DONE
                if (all) return@forEachIndexed
                try { onDone?.invoke(t) } catch (_: Exception) {}
            } catch (e: MiniHttp.Refused) {
                failed(t, e)
            } catch (e: HttpError) { // this file can't be opened any more; the others still can
                failed(t, e)
            }
        }
    }

    /** Makes the offer, asking for the PIN if the other phone wants one. Returns its id. */
    private fun ask(body: ByteArray): String {
        while (true) {
            if (stopped) throw IOException("stopped")
            val nonce = randomHex(12)
            val q = mutableMapOf("from" to myName, "id" to myId, "n" to nonce)
            if (pairKey != null) q["mac"] = hmac(pairKey, "offer|${peer.sid}|$nonce|${sha256(body).hex()}".toByteArray()).hex()
            val used = pin
            if (used.isNotEmpty()) q["s"] = used
            try {
                val r = again { call("POST", "/api/offer", q, body.inputStream(), body.size.toLong()) }
                // One of my own devices has to prove it, so nobody else can take its place.
                if (peer.mine && (pairKey == null || !MessageDigest.isEqual(r.optString("mac").toByteArray(), hmac(pairKey, "yes|$nonce".toByteArray()).hex().toByteArray()))) throw IOException("not my device")
                return r.getString("id")
            } catch (e: MiniHttp.Refused) {
                if (!e.json.optBoolean("pin")) throw e
                wrongPin = used.isNotEmpty()
                phase = Phase.NEEDS_PIN
                while (!stopped && phase == Phase.NEEDS_PIN) Thread.sleep(150)
            }
        }
    }

    /** Returns false if the other phone already had it. */
    private fun upload(offer: String, p: Piece, t: Transfer): Boolean {
        val id = mapOf("o" to offer, "name" to p.name, "size" to "${p.size}", "dir" to p.dir)
        val s = again { call("POST", "/api/start", id) }
        if (s.getBoolean("done")) { t.bytes.addAndGet(p.size); return false }
        val chunk = s.getLong("chunk")
        val have = s.getJSONArray("have").let { a -> (0 until a.length()).map { a.getInt(it) }.toSet() }
        fun sizeOf(i: Int) = minOf(chunk, p.size - i * chunk)
        val todo = ConcurrentLinkedQueue<Int>()
        for (i in 0 until ((p.size + chunk - 1) / chunk).toInt()) if (i in have) t.bytes.addAndGet(sizeOf(i)) else todo.add(i)
        val problem = CopyOnWriteArrayList<Exception>()
        val lanes = List(minOf(LANES, todo.size)) {
            Thread {
                try {
                    while (problem.isEmpty() && !stopped) {
                        val i = todo.poll() ?: break
                        again {
                            var n = 0L
                            try {
                                p.open(i * chunk).use { src -> call("PUT", "/api/chunk", id + ("i" to "$i"), src, sizeOf(i)) { b -> n += b; t.bytes.addAndGet(b.toLong()); totalBytes.addAndGet(b.toLong()) } }
                            } catch (e: Exception) { t.bytes.addAndGet(-n); throw e }
                        }
                    }
                } catch (e: Exception) { problem.add(e) }
            }.apply { isDaemon = true; start() }
        }
        lanes.forEach { it.join() }
        if (stopped) throw IOException("stopped")
        problem.firstOrNull()?.let { throw it }
        if (!again { call("POST", "/api/finish", id + ("mtime" to "${p.mtimeMs}")) }.optBoolean("ok")) throw IOException("incomplete")
        return true
    }

    companion object {
        const val CLIENT = "peer"
        const val HIDDEN = "hidden"
        private const val LANES = 4
    }
}

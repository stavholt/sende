package com.stavholt.sende.core

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * Two devices on different networks, joined by a 5-letter code. The server only passes messages on;
 * they are locked with a key it never has. room.html speaks the same language, so change both together.
 */
class RoomLink(
    private val server: String, val code: String, private val create: Boolean,
    private val backend: Backend, private val myName: String, private val rules: Rules, private val retryMs: Long = 1500, private val patience: Long = 120_000,
) : Link {
    enum class Phase { CONNECTING, WAITING, CHECK, THEIR_TURN, READY, RECONNECTING, ENDED }
    enum class Why { NONE, NO_ROOM, TAKEN, FULL, TIME_UP, TOO_MUCH, BUSY, UNREACHABLE, LEFT, UNSAFE }

    override val transfers: MutableList<Transfer> = CopyOnWriteArrayList()
    override val received: MutableList<TextItem> = CopyOnWriteArrayList()
    private val them = Client(CLIENT)
    override val clients: MutableList<Client> = CopyOnWriteArrayList()
    override val totalBytes = AtomicLong()
    override val offers = Offers()
    override var onDone: ((Transfer) -> Unit)? = null
    @Volatile override var lastClientMs = 0L
        private set
    @Volatile var phase = Phase.CONNECTING
        private set
    @Volatile var why = Why.NONE
        private set
    /** The number both screens show. */
    @Volatile var check = ""
        private set
    val peerName: String get() = them.name
    /** The other side wants its PIN before it accepts files. */
    @Volatile var needsPin = false
        private set
    @Volatile var wrongPin = false
        private set

    private val me = randomHex(12)
    @Volatile private var stopped = false
    @Volatile private var ws: WebSocket? = null

    // Rebuilt for every connection, on the reading thread.
    private var hands = Handshake()
    private var theirCommit = ByteArray(0)
    @Volatile private var lock: Lock? = null
    private var theyResume = false
    /** Proves after a dropped connection that it's still the same device. */
    @Volatile private var bond = ByteArray(0)
    @Volatile private var iAgreed = false
    @Volatile private var theyAgreed = false
    /** Goes up when the other side is a new visitor, so nothing agreed with the last one counts. */
    @Volatile private var visitor = 0

    private val answers = LinkedBlockingQueue<JSONObject>()
    private val handled = ConcurrentHashMap.newKeySet<String>()

    fun start() = apply {
        offers.onAnswer = { o -> Thread { tellAnswer(o) }.start() }
        Thread(::listen, "sende-room").apply { isDaemon = true }.start()
        Thread(::sendAll, "sende-room-send").apply { isDaemon = true }.start()
        Thread({ while (!stopped) { try { Thread.sleep(20_000); ws?.ping() } catch (_: Exception) {} } }, "sende-room-ping").apply { isDaemon = true }.start()
    }

    /** If this gets lost, it's told again after reconnecting. */
    private fun tellAnswer(o: Offer) {
        if (o.answer != Answer.ACCEPTED && o.answer != Answer.DECLINED) return
        val id = theirIds[o.id] ?: return
        try { tell(JSONObject().put("t", "answer").put("id", id).put("ok", o.answer == Answer.ACCEPTED)) } catch (_: IOException) {}
    }

    /** The person looked at the number. */
    fun agree(yes: Boolean) {
        if (!yes) { stop(); return }
        iAgreed = true
        Thread { try { tell(JSONObject().put("t", "ok")) } catch (_: IOException) {} }.start()
        settle()
    }

    fun givePin(pin: String) {
        needsPin = false
        val id = pinFor
        Thread { try { tell(JSONObject().put("t", "pin").put("id", id).put("pin", pin)) } catch (_: IOException) {} }.start()
    }

    @Volatile private var pinFor = ""

    override fun stop() {
        if (stopped) return
        stopped = true
        phase = Phase.ENDED
        val s = ws
        Thread {
            try { tell(JSONObject().put("t", "bye")) } catch (_: Exception) {}
            s?.close()
            synchronized(parts) { for (p in parts.values) try { if (p.have.isEmpty()) backend.discard(p.part) else p.part.close() } catch (_: Exception) {}; parts.clear() }
        }.start()
    }

    private fun end(reason: Why) {
        if (phase == Phase.ENDED) return
        why = reason
        phase = Phase.ENDED
        stopped = true
        for (t in transfers) if (t.state == State.ACTIVE) t.state = State.FAILED
        for (o in offers.all()) offers.gone(o.id)
        ws?.close()
    }

    private fun settle() { if (iAgreed && theyAgreed) phase = Phase.READY else if (iAgreed && phase == Phase.CHECK) phase = Phase.THEIR_TURN }

    // ---------------------------------------------------------------- listening

    private fun listen() {
        var since = System.currentTimeMillis()
        var tried = false
        while (!stopped) {
            try {
                // Whoever made the room may always come back to it.
                val s = WebSocket("$server/room/$code?role=${if (create) "create" else "join"}&me=$me")
                ws = s
                if (stopped) { s.close(); return }
                tried = true
                while (!stopped) {
                    val m = s.read()
                    since = System.currentTimeMillis()
                    if (m is String) plain(JSONObject(m)) else sealed(m as ByteArray)
                }
            } catch (e: WebSocket.Closed) {
                when (e.code) {
                    4004 -> return end(Why.NO_ROOM)
                    4009 -> return end(Why.TAKEN)
                    4008 -> return end(Why.FULL)
                    4010 -> return end(Why.TIME_UP)
                    4011 -> return end(Why.TOO_MUCH)
                    429, 503, 1027 -> return end(Why.BUSY)
                }
            } catch (e: GeneralSecurityException) {
                return end(Why.UNSAFE)
            } catch (e: HttpError) {
                return end(Why.UNSAFE)
            } catch (_: IOException) {
            } catch (e: org.json.JSONException) {
                return end(Why.UNSAFE)
            }
            ws?.close()
            lock = null
            if (stopped) return
            if (System.currentTimeMillis() - since > (if (tried) patience else 20_000)) return end(Why.UNREACHABLE)
            if (bond.isNotEmpty()) phase = Phase.RECONNECTING
            wake()
            Thread.sleep(retryMs)
        }
    }

    /** Messages before there's a key: from the server ("s") and the first three from the other side ("h"). */
    private fun plain(j: JSONObject) {
        when (j.optString("s")) {
            "waiting" -> if (bond.isEmpty()) phase = Phase.WAITING
            "left" -> { lock = null; phase = if (bond.isEmpty()) Phase.WAITING else Phase.RECONNECTING; wake() }
            "ready" -> {
                hands = Handshake()
                lock = null
                if (create) ws?.send(JSONObject().put("h", 1).put("commit", hands.commit.hex()).put("again", bond.isNotEmpty()).toString())
            }
        }
        when (j.optInt("h")) {
            1 -> if (!create) {
                theirCommit = j.getString("commit").unhex()
                theyResume = j.optBoolean("again")
                ws?.send(JSONObject().put("h", 2).put("pub", hands.pub.hex()).put("again", bond.isNotEmpty()).toString())
            }
            2 -> if (create && lock == null) {
                theyResume = j.optBoolean("again")
                ws?.send(JSONObject().put("h", 3).put("pub", hands.pub.hex()).put("nonce", hands.nonce.hex()).toString())
                agreed(j.getString("pub").unhex(), hands.pub, j.getString("pub").unhex(), hands.nonce)
            }
            3 -> if (!create && lock == null) {
                val pub = j.getString("pub").unhex()
                val nonce = j.getString("nonce").unhex()
                if (!Handshake.commitMatches(theirCommit, pub, nonce)) throw HttpError(400, "bad key")
                agreed(pub, pub, hands.pub, nonce)
            }
        }
    }

    private fun agreed(their: ByteArray, first: ByteArray, second: ByteArray, nonce: ByteArray) {
        val same = bond.isNotEmpty() && theyResume
        if (!same) {
            // Someone new. Anything unfinished belonged to the last visitor.
            bond = ByteArray(0); iAgreed = false; theyAgreed = false; visitor++
            for (o in offers.all()) offers.gone(o.id)
            theirIds.clear(); accepted.clear()
        }
        val secret = hands.secret(their)
        val salt = bond + code.toByteArray()
        val one = derive(secret, salt, "sende room first")
        val two = derive(secret, salt, "sende room second")
        lock = if (create) Lock(one, two) else Lock(two, one)
        check = Handshake.check(first, second, nonce, code)
        if (!same) bond = derive(secret, salt, "sende room bond")
        tell(JSONObject().put("t", "hello").put("name", myName).put("again", same))
    }

    private fun tell(j: JSONObject) = seal(0, j.toString().toByteArray())

    private val writing = Any()

    private fun seal(kind: Int, data: ByteArray, len: Int = data.size) {
        val s = ws ?: throw IOException("not connected")
        val l = lock ?: throw IOException("not connected")
        // Sealing and sending together keeps messages in the order of their numbers.
        synchronized(writing) { s.send(l.seal(kind, data, len)) }
    }

    private fun sealed(message: ByteArray) {
        val m = (lock ?: return).open(message)
        lastClientMs = System.currentTimeMillis()
        if (m[0].toInt() == 1) return data(m)
        val j = JSONObject(String(m, 1, m.size - 1))
        val t = j.getString("t")
        if (t == "hello") {
            them.name = j.optString("name").filter { it >= ' ' }.trim().take(40).ifEmpty { "Sende" }
            if (clients.isEmpty()) clients.add(them)
            if (iAgreed) tell(JSONObject().put("t", "ok"))
            phase = if (iAgreed && theyAgreed) Phase.READY else if (iAgreed) Phase.THEIR_TURN else Phase.CHECK
            for (o in accepted.values) tellAnswer(o)
            wake()
            return
        }
        if (t == "bye") return end(Why.LEFT)
        if (t == "ok") { theyAgreed = true; settle(); return }
        if (!iAgreed) return // nothing else counts before the number was compared
        when (t) {
            "answer", "have", "saved", "no" -> answers.add(j)
            "ack" -> { acked.set(j.getLong("n")); wake() }
            "offer" -> offered(j)
            "pin" -> pinned[j.optString("id")]?.let { pinTyped(it, j.optString("pin")) }
            "start" -> begin(j)
            "end" -> finish(j)
            "text" -> if (accepted[j.optString("id")]?.let { it.texts > 0 } == true && received.size < 200) received.add(TextItem("t" + received.size, j.getString("text").take(60_000)))
        }
    }

    // ---------------------------------------------------------------- receiving

    private class Part(val id: String, val i: Int, val name: String, val key: String, val size: Long, val mtime: Long, val part: PartFile, val t: Transfer, var at: Long) { val have = HashSet<Int>() }

    private val parts = HashMap<String, Part>()
    private var now: Part? = null
    /** Our offer id to theirs. */
    private val theirIds = ConcurrentHashMap<String, String>()
    private val accepted = ConcurrentHashMap<String, Offer>()
    private val pinned = ConcurrentHashMap<String, JSONObject>()
    private var pinTries = 0
    private var sinceAck = 0L
    private var gotBytes = 0L

    private fun offered(j: JSONObject) {
        val id = j.getString("id")
        accepted[id]?.let { tellAnswer(it); return } // asked again after reconnecting
        if (rules.senderPin.isNotEmpty() && !pinOk) { pinned[id] = j; tell(JSONObject().put("t", "answer").put("id", id).put("pin", true)); return }
        val list = j.optJSONArray("files") ?: JSONArray()
        val files = (0 until minOf(list.length(), 20_000)).map { i -> list.getJSONObject(i).let { OfferFile(safeDir(it.optString("d")), safeName(it.optString("n")), maxOf(0, it.optLong("s"))) } }
        val o = Offer(CLIENT, them.name, false, files, j.optInt("texts").coerceIn(0, 200))
        theirIds[o.id] = id
        accepted[id] = o
        offers.add(o, CLIENT, false)
        o.seenMs = Long.MAX_VALUE / 2 // the connection itself tells us if they leave
    }

    private var pinOk = false

    private fun pinTyped(offer: JSONObject, pin: String) {
        val id = offer.getString("id")
        if (pin == rules.senderPin) { pinOk = true; pinned.remove(id); offered(offer); return }
        if (++pinTries >= 5) return end(Why.UNSAFE)
        Thread.sleep(1000)
        tell(JSONObject().put("t", "answer").put("id", id).put("pin", true).put("wrong", true))
    }

    private fun begin(j: JSONObject) {
        val id = j.getString("id")
        val i = j.getInt("i")
        val o = accepted[id]?.takeIf { it.answer == Answer.ACCEPTED }
        val f = o?.files?.getOrNull(i)
        val reply = JSONObject().put("t", "have").put("id", id).put("i", i)
        if (f == null) { tell(reply.put("t", "no")); return }
        now = null
        gotBytes = 0
        sinceAck = 0
        val slot = "$id|$i"
        val open = synchronized(parts) { parts[slot] }
        if (open != null) { now = open; tell(reply.put("at", open.at)); return }
        val t = transfers.find { it.id == slot } ?: Transfer(slot, f.name, f.size, client = CLIENT).also { transfers.add(it) }
        if (t.state == State.DONE || backend.alreadySaved(f.dir, f.name, f.size)) {
            t.bytes.set(f.size)
            if (t.state != State.DONE) t.state = State.SKIPPED
            tell(reply.put("at", -1))
            return
        }
        val old = backend.resume(f.key)
        val p = try { Part(id, i, f.name, f.key, f.size, j.optLong("m"), old?.part ?: backend.createPart(f.dir, f.name, f.size), t, 0) } catch (e: IOException) {
            t.state = State.FAILED
            tell(reply.put("t", "no"))
            return
        }
        // Only whole pieces from the start count: a room sends each file in order.
        if (old != null) { while (p.have.size in old.have && (p.have.size + 1) * CHUNK <= f.size) p.have.add(p.have.size); p.at = p.have.size * CHUNK }
        t.bytes.set(p.at)
        synchronized(parts) { parts[slot] = p }
        now = p
        tell(reply.put("at", p.at))
    }

    private fun data(m: ByteArray) {
        val n = m.size - 1
        gotBytes += n
        sinceAck += n
        val p = now
        if (p != null && p.at + n <= p.size) {
            p.part.write(ByteBuffer.wrap(m, 1, n), p.at)
            p.at += n
            p.t.bytes.set(p.at)
            totalBytes.addAndGet(n.toLong())
            val whole = (p.at / CHUNK).toInt()
            if (whole > p.have.size) { while (p.have.size < whole) p.have.add(p.have.size); backend.remember(p.key, p.part, p.have) }
        }
        if (sinceAck >= PIECE * 2) { sinceAck = 0; tell(JSONObject().put("t", "ack").put("n", gotBytes)) }
    }

    private fun finish(j: JSONObject) {
        val p = now
        now = null
        val reply = JSONObject().put("id", j.getString("id")).put("i", j.getInt("i"))
        if (p == null || p.id != j.getString("id") || p.i != j.getInt("i") || p.at != p.size) { tell(reply.put("t", "no")); return }
        synchronized(parts) { parts.remove("${p.id}|${p.i}") }
        val saved = backend.commit(p.part, p.name, p.mtime)
        backend.forget(p.key)
        p.t.savedAs = saved
        p.t.state = State.DONE
        try { onDone?.invoke(p.t) } catch (_: Exception) {}
        tell(reply.put("t", "saved").put("name", saved.name))
    }

    // ---------------------------------------------------------------- sending

    /** The connection dropped halfway; carry on when it's back. */
    private class Dropped : IOException()
    private class Refused : Exception()

    private val gate = Object()
    private fun wake() = synchronized(gate) { gate.notifyAll() }
    private val acked = AtomicLong()
    private var sentBytes = 0L

    private fun ready() {
        while (!stopped && phase != Phase.READY) synchronized(gate) { gate.wait(200) }
        if (stopped) throw InterruptedException()
    }

    private fun reply(vararg kinds: String, match: (JSONObject) -> Boolean): JSONObject {
        while (true) {
            if (stopped) throw InterruptedException()
            if (phase != Phase.READY) throw Dropped()
            val j = answers.poll(200, TimeUnit.MILLISECONDS) ?: continue
            if (j.getString("t") in kinds && match(j)) return j
        }
    }

    private fun sendAll() {
        try {
            while (true) {
                ready()
                val items = backend.outbox().filter { it.id !in handled }
                val texts = backend.texts().filter { it.id !in handled }
                if (items.isEmpty() && texts.isEmpty()) { Thread.sleep(200); if (phase == Phase.READY) lastClientMs = System.currentTimeMillis(); continue }
                val rows = items.map { f -> transfers.find { it.out && it.fileId == f.id } ?: Transfer("out|${f.id}", f.name, f.size, out = true, client = CLIENT, fileId = f.id).also { transfers.add(it) } }
                try { batch(items, rows, texts) } catch (e: Refused) { for (t in rows) if (t.state == State.ACTIVE) t.state = State.FAILED } catch (e: NewVisitor) { continue }
                handled += items.map { it.id } + texts.map { it.id }
            }
        } catch (_: InterruptedException) {}
    }

    private class NewVisitor : Exception()

    private fun batch(items: List<OutFile>, rows: List<Transfer>, texts: List<TextItem>) {
        val who = visitor
        val id = randomHex(8)
        val pieces = items.map { backend.pieces(it) }
        val offer = JSONObject().put("t", "offer").put("id", id).put("texts", texts.size)
            .put("files", JSONArray(pieces.flatten().map { JSONObject().put("n", it.name).put("d", it.dir).put("s", it.size) }))
        /** Does a step again after a dropped connection, as long as it's still the same device. */
        fun <T> steady(work: () -> T): T {
            while (true) {
                ready()
                if (visitor != who) throw NewVisitor()
                try { return work() } catch (e: Dropped) { continue } catch (e: HttpError) { throw e } catch (e: IOException) { Thread.sleep(200) }
            }
        }
        steady {
            tell(offer)
            while (true) {
                val a = reply("answer") { it.optString("id") == id }
                if (a.optBoolean("pin")) { wrongPin = a.optBoolean("wrong"); pinFor = id; needsPin = true; continue }
                if (!a.optBoolean("ok")) throw Refused()
                break
            }
        }
        for (t in texts) steady { tell(JSONObject().put("t", "text").put("id", id).put("text", t.text)) }
        var i = 0
        items.forEachIndexed { n, _ ->
            val t = rows[n]
            var before = 0L
            var failed = false
            for (p in pieces[n]) {
                val at = i++
                try { steady { one(id, at, p, t, before) } } catch (e: HttpError) { failed = true } catch (e: Refused) { failed = true }
                before += p.size
                t.bytes.set(before)
            }
            if (failed) { t.state = State.FAILED; return@forEachIndexed }
            t.state = State.DONE
            try { onDone?.invoke(t) } catch (_: Exception) {}
        }
    }

    private fun one(id: String, i: Int, p: Piece, t: Transfer, before: Long) {
        answers.clear()
        val mine = { j: JSONObject -> j.optString("id") == id && j.optInt("i") == i }
        tell(JSONObject().put("t", "start").put("id", id).put("i", i).put("m", p.mtimeMs))
        val have = reply("have", "no", match = mine)
        if (have.getString("t") == "no") throw Refused()
        var at = have.getLong("at")
        if (at < 0) return
        sentBytes = 0
        acked.set(0)
        p.open(at).use { src ->
            val buf = ByteArray(PIECE)
            while (at < p.size) {
                val n = src.read(buf, 0, minOf(buf.size.toLong(), p.size - at).toInt())
                if (n < 0) throw HttpError(404, "file shorter than expected")
                // Not too far ahead of the other side, so nothing piles up on the server.
                while (sentBytes - acked.get() > WINDOW) { if (stopped) throw InterruptedException(); if (phase != Phase.READY) throw Dropped(); synchronized(gate) { gate.wait(100) } }
                try { seal(1, buf, n) } catch (e: IOException) { throw Dropped() }
                at += n
                sentBytes += n
                totalBytes.addAndGet(n.toLong())
                t.bytes.set(before + at)
            }
        }
        tell(JSONObject().put("t", "end").put("id", id).put("i", i))
        if (reply("saved", "no", match = mine).getString("t") == "no") throw Dropped()
    }

    companion object {
        const val CLIENT = "room"
        private const val PIECE = 128 * 1024
        private const val WINDOW = 4L * 1024 * 1024
        /** Without letters that look or sound like another one. */
        const val LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ"

        fun newCode(random: SecureRandom = SecureRandom()) = String(CharArray(5) { LETTERS[random.nextInt(LETTERS.length)] })

        /** What someone typed, tidied up, or null if it can't be a code. */
        fun readCode(typed: String): String? = typed.uppercase(java.util.Locale.ROOT).filter { it.isLetterOrDigit() }.takeIf { it.length == 5 && it.all { c -> c in LETTERS } }
    }
}

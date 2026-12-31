package com.stavholt.sende.core

// Transfer server that runs on the host phone. The other phone's browser talks to it.
//   Receive mode: files arrive in 16 MB pieces, several at once, and resume after drops.
//   Send mode:    the files the host picked are offered for download (with Range support).
// Plain JVM code (no Android imports) so it can be unit-tested on the computer.
// The wire protocol matches the desktop app's server.js.

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

const val CHUNK: Long = 16L * 1024 * 1024
private const val MAX_SIZE: Long = 1L shl 42 // 4 TB
private const val BUF = 1 shl 20
private const val MAX_WRONG_PINS = 10
private const val MAX_TEXT = 200_000L
private const val MAX_OFFER = 4_000_000L
private const val OFFER = "/api/offer/"
private const val OK = "{\"ok\":true}"
private val CRLF = "\r\n".toByteArray()

class HttpError(val code: Int, message: String, val json: String? = null) : Exception(message)

/** Something the host offers for download. With [files] > 0 it's a folder of that many files, sent as a ZIP. */
data class OutFile(val id: String, val name: String, val size: Long, val mime: String, val files: Int = 0)

/** A piece of text or a link. */
data class TextItem(val id: String, val text: String)

/** A half-received file from an earlier session. */
class Resumed(val part: PartFile, val have: Set<Int>)

/** Result of saving a received file: the final name and an app-specific reference (e.g. a content URI). */
data class Saved(val name: String, val ref: String? = null)

/** A file being received, written piece by piece at random offsets. Writes must be thread-safe. */
interface PartFile {
    fun write(buf: ByteBuffer, pos: Long)
    fun close()
}

/** What the server needs from the platform (Android storage, file picker results...). */
interface Backend {
    /** "send" (host offers files), "receive" (host accepts files) or "both". */
    val mode: String
    val deviceName: String
    fun outbox(): List<OutFile>
    fun texts(): List<TextItem> = emptyList()
    fun openRead(file: OutFile, offset: Long): InputStream
    /** Writes a folder as a ZIP, reporting the size of every piece of file data written. */
    fun writeZip(file: OutFile, out: OutputStream, onBytes: (Int) -> Unit) { throw HttpError(404, "not found") }
    /** The single files inside something offered. */
    fun pieces(file: OutFile): List<Piece> = listOf(Piece("", file.name, file.size, 0) { openRead(file, it) })
    /** A small JPEG of a photo or video, or null. */
    fun thumbnail(file: OutFile): ByteArray? = null
    /** The photo as a full-size JPG, or null if it can't be converted. */
    fun jpeg(file: OutFile): ByteArray? = null
    /** A stable id for this phone, so a computer recognises it next time. */
    val deviceId: String get() = ""
    /** Computers that may connect without the PIN. */
    fun isTrusted(key: String): Boolean = false
    fun trust(key: String, name: String) {}
    /** [dir] is "" or a safe relative folder such as "Holiday/Day 1". */
    fun alreadySaved(dir: String, name: String, size: Long): Boolean
    fun createPart(dir: String, name: String, size: Long): PartFile
    /** Reopens a half-received file, or null. */
    fun resume(key: String): Resumed? = null
    /** Notes which pieces of [part] are safely written, for [resume]. */
    fun remember(key: String, part: PartFile, have: Set<Int>) {}
    fun forget(key: String) {}
    fun commit(part: PartFile, name: String, mtimeMs: Long): Saved
    fun discard(part: PartFile)
}

enum class State { ACTIVE, DONE, SKIPPED, FAILED }

/** One file going to or coming from one device. */
class Transfer(val id: String, val name: String, val size: Long, val out: Boolean = false, val client: String = "", val fileId: String = id) {
    val bytes = AtomicLong()
    @Volatile var state = State.ACTIVE
    @Volatile var savedAs: Saved? = null
}

/** A phone or computer that has opened the page. */
class Client(val id: String) {
    /** What another Sende app calls itself. Browsers don't say. */
    @Volatile var name = ""
    @Volatile var agent = ""
    @Volatile var lastMs = 0L
}

/** Cleans a folder path from the other device. It can never point outside our own folder. */
fun safeDir(raw: String): String = raw.replace('\\', '/').split('/')
    .filter { it.isNotBlank() && it.trim() != "." && it.trim() != ".." }
    .take(10).joinToString("/") { safeName(it) }

fun safeName(raw: String): String {
    var name = raw.replace('\\', '/').substringAfterLast('/')
    name = name.replace(Regex("[<>:\"/\\\\|?*\\u0000-\\u001f]"), "_")
    name = name.replace(Regex("^[ .]+|[ .]+$"), "")
    return name.ifEmpty { "file" }
}

internal fun jstr(s: String): String {
    val sb = StringBuilder("\"")
    for (c in s) {
        when {
            c == '"' -> sb.append("\\\"")
            c == '\\' -> sb.append("\\\\")
            c == '\n' -> sb.append("\\n")
            c == '\r' -> sb.append("\\r")
            c == '\t' -> sb.append("\\t")
            c < ' ' -> sb.append(String.format("\\u%04x", c.code))
            else -> sb.append(c)
        }
    }
    return sb.append('"').toString()
}

class TransferServer(
    private val backend: Backend,
    private val pin: String,
    private val page: ByteArray,
    private val chunk: Long = CHUNK,
    /** Who may send, and whether to ask. Null saves everything without asking. */
    private val rules: Rules? = null,
    /** Set for "nearby" receiving: there's no page and no PIN, only offers from other Sende apps. */
    private val inbox: Inbox? = null,
) : Link {
    /** [sid] is a new random name every time, so a phone can't be followed by it. */
    class Inbox(val sid: String, val pairing: Pairing)

    override val offers = Offers()
    private var server: ServerSocket? = null
    private val pool: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "pt-http").apply { isDaemon = true } }
    private val sockets: MutableSet<Socket> = ConcurrentHashMap.newKeySet()
    private val sessions = LinkedHashMap<String, Incoming>() // guarded by itself
    private val finished = ConcurrentHashMap<String, Saved>()
    private val outgoing = ConcurrentHashMap<String, Transfer>()
    /** Different wrong PINs tried, per address. An old page repeating one stale PIN counts once. */
    private val wrongPins = ConcurrentHashMap<String, MutableSet<String>>()
    private val readBuf = ThreadLocal.withInitial { ByteArray(BUF) }

    /** Rows for the host's progress list, oldest first. */
    override val transfers: MutableList<Transfer> = CopyOnWriteArrayList()
    /** Text and links the other device sent, oldest first. */
    override val received: MutableList<TextItem> = CopyOnWriteArrayList()
    private val clientMap = ConcurrentHashMap<String, Client>()
    /** Devices that opened the page, in the order they came. */
    override val clients: MutableList<Client> = CopyOnWriteArrayList()
    /** Called once for every file that finishes, on a background thread. */
    @Volatile override var onDone: ((Transfer) -> Unit)? = null
    /** Every byte moved in either direction, for the speed display. */
    override val totalBytes = AtomicLong()
    @Volatile override var lastClientMs = 0L
        private set
    @Volatile var clientAgent = ""
        private set
    @Volatile var stopped = false
        private set

    val port: Int get() = server?.localPort ?: 0

    /** [journal] is false for a second copy of a file that's already arriving from another device. */
    private class Incoming(val key: String, val fileKey: String, val size: Long, val part: PartFile, val t: Transfer, val journal: Boolean) {
        val have: MutableSet<Int> = ConcurrentHashMap.newKeySet()
        val lock = Any()
    }

    private class Request(
        val method: String,
        val path: String,
        val query: Map<String, String>,
        val headers: Map<String, String>,
        val body: Body,
        val remote: String,
    )

    private class Body(private val src: InputStream, var remaining: Long) : InputStream() {
        override fun read(): Int {
            if (remaining <= 0) return -1
            val b = src.read()
            if (b >= 0) remaining--
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (remaining <= 0) return -1
            val n = src.read(b, off, minOf(len.toLong(), remaining).toInt())
            if (n > 0) remaining -= n
            return n
        }
    }

    // ---------------------------------------------------------------- lifecycle

    fun start(preferredPort: Int) {
        val s = ServerSocket()
        s.reuseAddress = true
        s.receiveBufferSize = 1 shl 20
        try {
            s.bind(InetSocketAddress(preferredPort))
        } catch (e: IOException) {
            s.bind(InetSocketAddress(0))
        }
        server = s
        Thread({
            while (!s.isClosed) {
                val c = try { s.accept() } catch (e: IOException) { break }
                pool.execute { serve(c) }
            }
        }, "pt-accept").apply { isDaemon = true }.start()
    }

    override fun stop() {
        stopped = true
        try { server?.close() } catch (_: IOException) {}
        for (c in sockets) try { c.close() } catch (_: IOException) {}
        pool.shutdownNow()
        val open = synchronized(sessions) { sessions.values.toList().also { sessions.clear() } }
        for (s in open) try {
            // Keep what arrived, so the same file can continue next time.
            if (s.journal && s.have.isNotEmpty()) s.part.close() else backend.discard(s.part)
        } catch (_: Exception) {}
    }

    // ---------------------------------------------------------------- connection handling

    private fun serve(c: Socket) {
        sockets.add(c)
        try {
            c.tcpNoDelay = true
            c.sendBufferSize = 1 shl 20
            val input = BufferedInputStream(c.getInputStream(), 1 shl 16)
            val out = BufferedOutputStream(c.getOutputStream(), 1 shl 16)
            while (!stopped) {
                c.soTimeout = 30_000 // idle keep-alive connection
                val req = readRequest(input, out, c.inetAddress?.hostAddress ?: "") ?: break
                c.soTimeout = 180_000 // big pieces on slow links
                val keep = handle(req, out)
                out.flush()
                if (!keep) break
            }
        } catch (_: Exception) {
            // connection dropped; the browser retries
        } finally {
            sockets.remove(c)
            try { c.close() } catch (_: IOException) {}
        }
    }

    private fun readLine(input: InputStream, allowEof: Boolean): String? {
        val sb = StringBuilder()
        while (true) {
            val c = input.read()
            if (c < 0) {
                if (allowEof && sb.isEmpty()) return null
                throw IOException("connection closed")
            }
            if (c == '\n'.code) break
            if (c != '\r'.code) sb.append(c.toChar())
            if (sb.length > 8192) throw HttpError(431, "header too long")
        }
        return sb.toString()
    }

    private fun readRequest(input: InputStream, out: OutputStream, remote: String): Request? {
        var line: String
        do {
            line = readLine(input, true) ?: return null
        } while (line.isEmpty())
        try {
            val parts = line.split(' ')
            if (parts.size < 3) throw HttpError(400, "bad request")
            val headers = HashMap<String, String>()
            for (n in 0..100) {
                val h = readLine(input, false)!!
                if (h.isEmpty()) break
                if (n == 100) throw HttpError(431, "too many headers")
                val i = h.indexOf(':')
                if (i > 0) headers[h.substring(0, i).trim().lowercase()] = h.substring(i + 1).trim()
            }
            if (headers.containsKey("transfer-encoding")) throw HttpError(411, "length required")
            val len = headers["content-length"]?.let { it.toLongOrNull() ?: throw HttpError(400, "bad length") } ?: 0L
            if (len < 0) throw HttpError(400, "bad length")
            val target = parts[1]
            val q = target.indexOf('?')
            val path = decode(if (q >= 0) target.substring(0, q) else target)
            val query = HashMap<String, String>()
            if (q >= 0) {
                for (kv in target.substring(q + 1).split('&')) {
                    if (kv.isEmpty()) continue
                    val e = kv.indexOf('=')
                    if (e < 0) query[decode(kv)] = "" else query[decode(kv.substring(0, e))] = decode(kv.substring(e + 1))
                }
            }
            return Request(parts[0].uppercase(), path, query, headers, Body(input, len), remote)
        } catch (e: HttpError) {
            sendJson(out, e.code, "{\"error\":${jstr(e.message ?: "error")}}", close = true)
            out.flush()
            throw IOException("bad request")
        }
    }

    private fun decode(s: String): String = try {
        URLDecoder.decode(s, "UTF-8")
    } catch (e: IllegalArgumentException) {
        throw HttpError(400, "bad encoding")
    }

    /** Handles one request. Returns false when the connection must be closed. */
    private fun handle(req: Request, out: OutputStream): Boolean {
        val keep: Boolean = try {
            route(req, out)
        } catch (e: HttpError) {
            // The request body may be unread, so don't reuse this connection.
            sendJson(out, e.code, e.json ?: "{\"error\":${jstr(e.message ?: "error")}}", close = true)
            // Hanging up while the other side is still talking would make it miss the reason.
            try { out.flush(); req.body.skip(minOf(req.body.remaining, 1L shl 20)) } catch (_: IOException) {}
            return false
        } catch (e: IOException) {
            return false
        } catch (e: Exception) {
            try { sendJson(out, 500, "{\"error\":${jstr(e.message ?: e.javaClass.simpleName)}}", close = true) } catch (_: Exception) {}
            return false
        }
        if (!keep || req.headers["connection"].equals("close", ignoreCase = true)) return false
        if (req.body.remaining > 0) {
            if (req.body.remaining > 65536) return false
            req.body.skip(req.body.remaining)
            while (req.body.read() >= 0) { /* drain */ }
        }
        return true
    }

    // ---------------------------------------------------------------- routes

    private fun route(req: Request, out: OutputStream): Boolean {
        val route = "${req.method} ${req.path}"
        if (inbox != null) return inboxRoute(inbox, route, req, out)
        if (route == "GET /" || route == "GET /index.html") {
            send(out, 200, page, "text/html; charset=utf-8")
            return true
        }
        if (route == "GET /favicon.ico") {
            send(out, 204, ByteArray(0), "image/x-icon")
            return true
        }

        // A remembered computer sends its long random key instead of the PIN.
        val key = req.query["k"] ?: ""
        val known = key.length >= 32 && backend.mode == "both" && backend.isTrusted(key)
        val given = req.query["p"] ?: ""
        if (!known && key.isNotEmpty() && given.isEmpty()) throw HttpError(403, "not remembered")
        if (!known && (wrongPins[req.remote]?.size ?: 0) >= MAX_WRONG_PINS) {
            throw HttpError(403, "Too many wrong PINs. Stop and start again on the other phone.")
        }
        if (!known && !MessageDigest.isEqual(given.toByteArray(), pin.toByteArray())) {
            if (given.isNotEmpty()) wrongPins.getOrPut(req.remote) { ConcurrentHashMap.newKeySet() }.add(given)
            Thread.sleep(1000) // slow down PIN guessing
            throw HttpError(403, "wrong PIN")
        }
        lastClientMs = System.currentTimeMillis()
        req.headers["user-agent"]?.let { clientAgent = it }
        val c = client(req)

        when (route) {
            "GET /api/ping" -> {
                sendJson(out, 200, "{\"ok\":true,\"mode\":${jstr(backend.mode)},\"device\":${jstr(backend.deviceName)},\"id\":${jstr(backend.deviceId)},\"remembered\":$known}")
                return true
            }
            "GET /api/outbox" -> {
                val files = backend.outbox().joinToString(",") { f ->
                    val t = outgoing[c + "|" + f.id]
                    "{\"id\":${jstr(f.id)},\"name\":${jstr(f.name)},\"size\":${f.size},\"type\":${jstr(f.mime)}," +
                        "\"files\":${f.files},\"thumb\":${hasPreview(f)},\"heic\":${isHeic(f)},\"sent\":${t?.bytes?.get() ?: 0L},\"done\":${t?.state == State.DONE}}"
                }
                val texts = backend.texts().joinToString(",") { "{\"id\":${jstr(it.id)},\"text\":${jstr(it.text)}}" }
                sendJson(out, 200, "{\"files\":[$files],\"texts\":[$texts]}")
                return true
            }
            "POST /api/trust" -> {
                if (backend.mode != "both") throw HttpError(409, "Only computers can be remembered.")
                val new = req.query["key"] ?: ""
                if (new.length !in 32..128 || !new.all { it.isLetterOrDigit() }) throw HttpError(400, "bad key")
                backend.trust(new, (req.query["name"] ?: "").take(60))
                sendJson(out, 200, "{\"ok\":true}")
                return true
            }
            "GET /zip" -> return downloadPicked(req, out, c)
            "POST /api/text" -> {
                requireReceive()
                takeText(req)
                sendJson(out, 200, "{\"ok\":true}")
                return true
            }
            "POST /api/offer" -> {
                requireReceive()
                sendJson(out, 200, offer(req, c, "", mine = known))
                return true
            }
            "POST /api/start" -> {
                requireReceive()
                val a = fileArgs(req, c)
                gate(req, c, a, known, mayAsk = true)
                sendJson(out, 200, start(a))
                return true
            }
            "PUT /api/chunk" -> {
                requireReceive()
                val a = fileArgs(req, c)
                gate(req, c, a, known, mayAsk = false)
                writeChunk(a, req)
                sendJson(out, 200, "{\"ok\":true}")
                return true
            }
            "POST /api/finish" -> {
                requireReceive()
                val a = fileArgs(req, c)
                gate(req, c, a, known, mayAsk = false)
                val mtime = req.query["mtime"]?.toLongOrNull() ?: 0L
                sendJson(out, 200, finish(a, mtime))
                return true
            }
        }
        if (req.path.startsWith(OFFER)) return offerState(req, out)
        if ((req.method == "GET" || req.method == "HEAD") && req.path.startsWith("/dl/")) {
            return download(req, out, req.path.substring(4), c)
        }
        if (req.method == "GET" && req.path.startsWith("/thumb/")) return picture(out, find(req.path.substring(7)), null, backend::thumbnail)
        if (req.method == "GET" && req.path.startsWith("/jpg/")) {
            val f = find(req.path.substring(5))
            picture(out, f, f.name.substringBeforeLast('.') + ".jpg", backend::jpeg)
            // Counts as delivered, like the original would.
            outgoingTransfer(f, c).let { it.bytes.set(f.size); done(it) }
            return true
        }
        throw HttpError(404, "not found")
    }

    // ---------------------------------------------------------------- asking first

    /** Everything another Sende app may ask of this phone while it's only waiting for files. */
    private fun inboxRoute(box: Inbox, route: String, req: Request, out: OutputStream): Boolean {
        val r = rules!!
        if (req.path.startsWith(OFFER)) return offerState(req, out)
        when (route) {
            "POST /api/offer" -> {
                val body = readBody(req)
                val nonce = req.query["n"] ?: ""
                val key = r.pairKey(req.query["id"] ?: "")
                val mine = key != null && nonce.length >= 16 && usedNonces.add(nonce) &&
                    MessageDigest.isEqual((req.query["mac"] ?: "").toByteArray(), hmac(key, "offer|${box.sid}|$nonce|${sha256(body).hex()}".toByteArray()).hex().toByteArray())
                if (!mine && !r.open) throw HttpError(403, PeerSender.HIDDEN)
                val c = client(req)
                val from = (req.query["from"] ?: "").trim().take(60)
                clientMap[c]?.name = from
                val answer = JSONObject(offer(req, c, from, mine, body))
                if (mine) answer.put("mac", hmac(key!!, "yes|$nonce".toByteArray()).hex())
                sendJson(out, 200, answer.toString())
                return true
            }
            "POST /api/pair" -> {
                if (!r.open) throw HttpError(403, PeerSender.HIDDEN)
                sendJson(out, 200, box.pairing.handle(req.query).toString())
                return true
            }
        }
        val o = offers.find(req.query["o"] ?: "")?.takeIf { it.answer == Answer.ACCEPTED } ?: throw HttpError(403, "not accepted")
        lastClientMs = System.currentTimeMillis()
        val file = {
            fileArgs(req, o.client).also { if (!o.covers(it.fileKey)) throw HttpError(403, "not accepted") }
        }
        when (route) {
            "POST /api/start" -> sendJson(out, 200, start(file()))
            "PUT /api/chunk" -> { writeChunk(file(), req); sendJson(out, 200, OK) }
            "POST /api/finish" -> sendJson(out, 200, finish(file(), req.query["mtime"]?.toLongOrNull() ?: 0L))
            "POST /api/text" -> {
                if (o.texts == 0) throw HttpError(403, "not accepted")
                takeText(req)
                sendJson(out, 200, OK)
            }
            else -> throw HttpError(404, "not found")
        }
        return true
    }

    private val usedNonces: MutableSet<String> = ConcurrentHashMap.newKeySet()

    private fun readBody(req: Request): ByteArray {
        if (req.body.remaining > MAX_OFFER) throw HttpError(413, "Too many files at once. Send a folder instead.")
        return req.body.readBytes()
    }

    /** Someone says what they want to send. Paired devices can be accepted at once. */
    private fun offer(req: Request, c: String, from: String, mine: Boolean, body: ByteArray = readBody(req)): String {
        val r = rules
        if (r != null && !mine) checkSenderPin(req, r)
        val j = try { JSONObject(String(body)) } catch (e: JSONException) { throw HttpError(400, "bad offer") }
        val list = j.optJSONArray("files") ?: JSONArray()
        val files = (0 until list.length()).map { i ->
            val f = list.optJSONObject(i) ?: throw HttpError(400, "bad offer")
            OfferFile(safeDir(f.optString("d")), safeName(f.optString("n")), f.optLong("s", -1).also { if (it !in 0..MAX_SIZE) throw HttpError(400, "bad size") })
        }
        val texts = j.optInt("texts").coerceIn(0, 200)
        if (files.isEmpty() && texts == 0) throw HttpError(400, "bad offer")
        // Choosing the same files again to continue doesn't ask twice.
        val before = offers.all().filter { it.client == c && it.answer == Answer.ACCEPTED }
        val accept = r == null || (mine && r.autoAccept) || (inbox == null && texts == 0 && files.all { f -> before.any { it.covers(f.key) } })
        val o = offers.add(Offer(c, from, mine, files, texts), req.remote, accept)
        return "{\"id\":\"${o.id}\",\"answer\":\"${o.answer}\"}"
    }

    private fun offerState(req: Request, out: OutputStream): Boolean {
        val o = offers.find(req.path.substring(OFFER.length).removeSuffix("/cancel")) ?: throw HttpError(404, "not found")
        if (req.method == "POST" && req.path.endsWith("/cancel")) offers.gone(o.id)
        o.seenMs = System.currentTimeMillis()
        sendJson(out, 200, "{\"id\":\"${o.id}\",\"answer\":\"${o.answer}\"}")
        return true
    }

    private fun checkSenderPin(req: Request, r: Rules) {
        val want = r.senderPin
        if (want.isEmpty()) return
        val given = req.query["s"] ?: ""
        val tried = wrongPins.getOrPut("sender " + req.remote) { ConcurrentHashMap.newKeySet() }
        if (tried.size >= MAX_WRONG_PINS) throw HttpError(403, "Too many wrong PINs. Stop and start again on the other phone.")
        if (MessageDigest.isEqual(given.toByteArray(), want.toByteArray())) return
        if (given.isNotEmpty()) { tried.add(given); Thread.sleep(1000) }
        throw HttpError(401, "PIN needed", "{\"error\":\"This phone asks senders for a PIN.\",\"pin\":true}")
    }

    /** Nothing is written unless it was accepted. Sende for Windows 1.5 doesn't ask, so its first file waits here. */
    private fun gate(req: Request, c: String, a: FileArgs, known: Boolean, mayAsk: Boolean) {
        val r = rules ?: return
        if (known && r.autoAccept) return
        val mine = offers.all().filter { it.client == c }
        if (mine.any { it.answer == Answer.ACCEPTED && it.covers(a.fileKey) }) return
        if (!mayAsk) throw HttpError(403, "not accepted")
        if (!known) checkSenderPin(req, r)
        val o = synchronized(offers) {
            mine.find { it.open && it.answer == Answer.PENDING }?.also { it.add(OfferFile(a.dir, a.name, a.size)) }
                ?: offers.add(Offer(c, "", known, listOf(OfferFile(a.dir, a.name, a.size)), open = true), req.remote, false)
        }
        when (offers.await(o, 50_000)) {
            Answer.ACCEPTED -> return
            Answer.PENDING -> throw HttpError(403, "Nobody accepted it on the phone. Try again.")
            else -> throw HttpError(403, "Declined on the phone")
        }
    }

    private fun takeText(req: Request) {
        if (req.body.remaining > MAX_TEXT) throw HttpError(413, "That text is too long. Send it as a file.")
        val text = req.body.readBytes().toString(Charsets.UTF_8).trim()
        if (text.isEmpty()) throw HttpError(400, "no text")
        if (received.size < 200) received.add(TextItem("t" + received.size, text))
    }

    private fun requireReceive() {
        if (backend.mode == "send") throw HttpError(409, "The other phone is sending files, not receiving.")
    }

    /** Which device is asking. The page makes up a random id, so several can take part at once. */
    private fun client(req: Request): String {
        val id = (req.query["c"] ?: "").filter { it.isLetterOrDigit() }.take(32)
        val known = clientMap[id] ?: if (clientMap.size >= 64) return "" else clientMap.getOrPut(id) { Client(id).also { clients.add(it) } }
        req.headers["user-agent"]?.let { known.agent = it }
        known.lastMs = System.currentTimeMillis()
        return id
    }

    private class FileArgs(val client: String, val dir: String, val name: String, val size: Long) {
        /** The same file, whoever sends it. */
        val fileKey = "$dir|$name|$size"
        val key = "$client|$fileKey"
    }

    private fun fileArgs(req: Request, client: String): FileArgs {
        val name = req.query["name"] ?: throw HttpError(400, "missing name or size")
        val size = req.query["size"]?.toLongOrNull() ?: throw HttpError(400, "missing name or size")
        if (size < 0 || size > MAX_SIZE) throw HttpError(400, "bad size")
        return FileArgs(client, safeDir(req.query["dir"] ?: ""), safeName(name), size)
    }

    private fun nchunks(size: Long): Int = ((size + chunk - 1) / chunk).toInt()

    // ---------------------------------------------------------------- receiving

    private fun chunkSize(size: Long, i: Int) = minOf(chunk, size - i * chunk)

    private fun session(a: FileArgs): Incoming {
        synchronized(sessions) {
            sessions[a.key]?.let { return it }
            val first = sessions.values.none { it.fileKey == a.fileKey }
            val old = if (first) backend.resume(a.fileKey) else null
            val t = Transfer(a.key, a.name, a.size, client = a.client)
            val s = Incoming(a.key, a.fileKey, a.size, old?.part ?: backend.createPart(a.dir, a.name, a.size), t, first)
            if (old != null) {
                s.have.addAll(old.have.filter { it in 0 until nchunks(a.size) })
                t.bytes.set(s.have.sumOf { chunkSize(a.size, it) })
            }
            sessions[a.key] = s
            transfers.add(t)
            return s
        }
    }

    private fun start(a: FileArgs): String {
        val active = synchronized(sessions) { sessions[a.key] }
        if (active == null && (finished.containsKey(a.key) || backend.alreadySaved(a.dir, a.name, a.size))) {
            if (transfers.none { it.id == a.key }) {
                transfers.add(Transfer(a.key, a.name, a.size, client = a.client).apply { bytes.set(a.size); state = State.SKIPPED })
            }
            return "{\"done\":true}"
        }
        val s = active ?: session(a)
        val have = s.have.sorted().joinToString(",")
        return "{\"done\":false,\"chunk\":$chunk,\"have\":[$have]}"
    }

    private fun writeChunk(a: FileArgs, req: Request) {
        val size = a.size
        val i = req.query["i"]?.toIntOrNull() ?: throw HttpError(400, "bad chunk index")
        if (i < 0 || i >= nchunks(size)) throw HttpError(400, "bad chunk index")
        val expected = chunkSize(size, i)
        if (req.body.remaining != expected) throw HttpError(400, "bad chunk length")
        if (finished.containsKey(a.key)) throw HttpError(409, "file already saved")
        val s = session(a)
        val buf = readBuf.get()!!
        var pos = i * chunk
        var got = 0L
        var ok = false
        try {
            while (got < expected) {
                val want = minOf(buf.size.toLong(), expected - got).toInt()
                val n = req.body.read(buf, 0, want)
                if (n < 0) throw IOException("upload interrupted")
                s.part.write(ByteBuffer.wrap(buf, 0, n), pos)
                pos += n
                got += n
                s.t.bytes.addAndGet(n.toLong())
                totalBytes.addAndGet(n.toLong())
            }
            ok = s.have.add(i)
        } finally {
            if (!ok) s.t.bytes.addAndGet(-got) // failed, or a repeat of a piece we already had
        }
        if (ok && s.journal) synchronized(s.lock) {
            if (!finished.containsKey(a.key)) backend.remember(s.fileKey, s.part, s.have)
        }
    }

    private fun finish(a: FileArgs, mtime: Long): String {
        val key = a.key
        val size = a.size
        finished[key]?.let { return "{\"ok\":true,\"saved\":${jstr(it.name)}}" }
        val s = synchronized(sessions) { sessions[key] } ?: throw HttpError(400, "unknown file; start it again")
        synchronized(s.lock) {
            finished[key]?.let { return "{\"ok\":true,\"saved\":${jstr(it.name)}}" }
            val missing = nchunks(size) - s.have.size
            if (missing > 0) return "{\"ok\":false,\"missing\":$missing}"
            val saved = backend.commit(s.part, a.name, mtime)
            finished[key] = saved
            if (s.journal) backend.forget(s.fileKey)
            synchronized(sessions) { sessions.remove(key) }
            s.t.savedAs = saved
            s.t.bytes.set(size)
            done(s.t)
            return "{\"ok\":true,\"saved\":${jstr(saved.name)}}"
        }
    }

    // ---------------------------------------------------------------- sending

    /** Marks a transfer finished and reports it, once. */
    private fun done(t: Transfer) {
        synchronized(t) {
            if (t.state == State.DONE) return
            t.state = State.DONE
        }
        try { onDone?.invoke(t) } catch (_: Exception) {}
    }

    private fun outgoingTransfer(f: OutFile, client: String): Transfer = synchronized(outgoing) {
        outgoing.getOrPut("$client|${f.id}") {
            Transfer("$client|${f.id}", f.name, f.size, out = true, client = client, fileId = f.id).also { transfers.add(it) }
        }
    }

    /** Bytes one device has downloaded so far of an outbox file. */
    fun sentBytes(id: String, client: String = ""): Long = outgoing["$client|$id"]?.bytes?.get() ?: 0L

    private fun find(id: String) = backend.outbox().find { it.id == id } ?: throw HttpError(404, "not found")

    private fun hasPreview(f: OutFile) = f.files == 0 && (f.mime.startsWith("image/") || f.mime.startsWith("video/"))

    private fun isHeic(f: OutFile) = f.files == 0 && f.name.substringAfterLast('.', "").lowercase() in setOf("heic", "heif")

    private fun picture(out: OutputStream, f: OutFile, saveAs: String?, make: (OutFile) -> ByteArray?): Boolean {
        val body = make(f) ?: throw HttpError(404, "no picture")
        val h = mutableListOf("Content-Type" to "image/jpeg", "Content-Length" to body.size.toString(), "Cache-Control" to if (saveAs == null) "max-age=3600" else "no-store")
        if (saveAs != null) h.add("Content-Disposition" to disposition(saveAs))
        writeHead(out, 200, h)
        out.write(body)
        return true
    }

    /** The files someone ticked, as one ZIP. Each still counts as its own transfer. */
    private fun downloadPicked(req: Request, out: OutputStream, client: String): Boolean {
        val ids = (req.query["ids"] ?: "").split(',').toSet()
        val picked = backend.outbox().filter { it.id in ids && it.files == 0 }
        if (picked.isEmpty()) throw HttpError(404, "not found")
        writeHead(out, 200, listOf("Content-Type" to "application/zip", "Content-Disposition" to disposition("Sende files.zip"), "Transfer-Encoding" to "chunked", "Cache-Control" to "no-store"))
        val body = ChunkedOut(out)
        val zip = ZipOutputStream(BufferedOutputStream(body, 1 shl 18))
        zip.setLevel(Deflater.NO_COMPRESSION)
        val used = HashSet<String>()
        val buf = readBuf.get()!!
        for (f in picked) {
            val t = outgoingTransfer(f, client)
            t.bytes.set(0)
            var name = f.name
            var n = 1
            while (!used.add(name.lowercase())) {
                val dot = f.name.lastIndexOf('.').let { if (it > 0) it else f.name.length }
                name = f.name.substring(0, dot) + " (" + n++ + ")" + f.name.substring(dot)
            }
            zip.putNextEntry(ZipEntry(name))
            backend.openRead(f, 0).use { src ->
                while (true) {
                    val r = src.read(buf)
                    if (r < 0) break
                    zip.write(buf, 0, r)
                    t.bytes.addAndGet(r.toLong())
                    totalBytes.addAndGet(r.toLong())
                }
            }
            zip.closeEntry()
            t.bytes.set(f.size)
            done(t)
        }
        zip.finish()
        zip.flush()
        body.end()
        return true
    }

    /** A folder as a ZIP. Its final size isn't known beforehand, so it's sent in chunks. */
    private fun downloadZip(req: Request, out: OutputStream, f: OutFile, client: String): Boolean {
        writeHead(out, 200, listOf(
            "Content-Type" to "application/zip",
            "Content-Disposition" to disposition(f.name + ".zip"),
            "Transfer-Encoding" to "chunked",
            "Cache-Control" to "no-store",
        ))
        if (req.method == "HEAD") return true
        val t = outgoingTransfer(f, client)
        t.bytes.set(0)
        val body = ChunkedOut(out)
        backend.writeZip(f, body) { n ->
            t.bytes.addAndGet(n.toLong())
            totalBytes.addAndGet(n.toLong())
        }
        body.end()
        t.bytes.set(f.size)
        done(t)
        return true
    }

    private class ChunkedOut(private val out: OutputStream) : OutputStream() {
        override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
        override fun write(b: ByteArray, off: Int, len: Int) {
            if (len == 0) return // an empty chunk would end the file
            out.write((len.toString(16) + "\r\n").toByteArray())
            out.write(b, off, len)
            out.write(CRLF)
        }
        override fun flush() = out.flush()
        fun end() { out.write("0\r\n\r\n".toByteArray()); out.flush() }
    }

    private fun disposition(name: String): String {
        val enc = URLEncoder.encode(name, "UTF-8").replace("+", "%20")
        val ascii = name.map { if (it.code in 32..126 && it != '"' && it != '\\') it else '_' }.joinToString("")
        return "attachment; filename=\"$ascii\"; filename*=UTF-8''$enc"
    }

    private fun download(req: Request, out: OutputStream, id: String, client: String): Boolean {
        val f = backend.outbox().find { it.id == id } ?: throw HttpError(404, "not found")
        if (f.files > 0) return downloadZip(req, out, f, client)
        val size = f.size
        var start = 0L
        var end = size - 1
        var code = 200
        val m = Regex("^bytes=(\\d*)-(\\d*)$").find(req.headers["range"]?.trim() ?: "")
        if (m != null && size > 0 && (m.groupValues[1].isNotEmpty() || m.groupValues[2].isNotEmpty())) {
            val a = m.groupValues[1]
            val b = m.groupValues[2]
            if (a.isNotEmpty()) {
                start = a.toLong()
                end = minOf(if (b.isNotEmpty()) b.toLong() else size - 1, size - 1)
            } else {
                start = maxOf(0L, size - b.toLong())
            }
            if (start > end) {
                writeHead(out, 416, listOf("Content-Range" to "bytes */$size", "Content-Length" to "0", "Connection" to "close"))
                return false
            }
            code = 206
        }
        val len = if (size == 0L) 0L else end - start + 1
        val headers = mutableListOf(
            "Content-Type" to f.mime.ifEmpty { "application/octet-stream" },
            "Content-Disposition" to if (req.query["view"] == "1") "inline" else disposition(f.name),
            "Accept-Ranges" to "bytes",
            "Content-Length" to len.toString(),
            "Cache-Control" to "no-store",
        )
        if (code == 206) headers.add("Content-Range" to "bytes $start-$end/$size")
        // Looking at a photo full size isn't the same as saving it, so it isn't counted.
        val t = if (req.query["view"] == "1") Transfer("", f.name, size) else outgoingTransfer(f, client)
        if (req.method == "HEAD" || len == 0L) {
            writeHead(out, code, headers)
            if (len == 0L && req.method == "GET" && t.out) done(t)
            return true
        }
        val src = backend.openRead(f, start) // may throw HttpError before anything is sent
        src.use {
            writeHead(out, code, headers)
            val buf = readBuf.get()!!
            var left = len
            var pos = start
            while (left > 0) {
                val n = src.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                if (n < 0) throw IOException("file shorter than expected")
                out.write(buf, 0, n)
                left -= n
                pos += n
                totalBytes.addAndGet(n.toLong())
                if (pos > t.bytes.get()) t.bytes.set(pos)
            }
            out.flush()
        }
        if (t.out && t.bytes.get() >= size) done(t)
        return true
    }

    // ---------------------------------------------------------------- responses

    private fun reason(code: Int) = when (code) {
        200 -> "OK"; 204 -> "No Content"; 206 -> "Partial Content"; 400 -> "Bad Request"
        401 -> "Unauthorized"; 429 -> "Too Many Requests"; 403 -> "Forbidden"; 404 -> "Not Found"; 409 -> "Conflict"; 411 -> "Length Required"; 413 -> "Content Too Large"
        416 -> "Range Not Satisfiable"; 431 -> "Request Header Fields Too Large"; else -> "Error"
    }

    private fun writeHead(out: OutputStream, code: Int, headers: List<Pair<String, String>>) {
        val sb = StringBuilder("HTTP/1.1 ").append(code).append(' ').append(reason(code)).append("\r\n")
        for ((k, v) in headers) sb.append(k).append(": ").append(v).append("\r\n")
        sb.append("\r\n")
        out.write(sb.toString().toByteArray(Charsets.UTF_8))
    }

    private fun send(out: OutputStream, code: Int, body: ByteArray, type: String, close: Boolean = false) {
        val h = mutableListOf("Content-Type" to type, "Content-Length" to body.size.toString(), "Cache-Control" to "no-store")
        if (close) h.add("Connection" to "close")
        writeHead(out, code, h)
        out.write(body)
        out.flush()
    }

    private fun sendJson(out: OutputStream, code: Int, json: String, close: Boolean = false) =
        try {
            send(out, code, json.toByteArray(Charsets.UTF_8), "application/json", close)
        } catch (e: SocketException) {
            // client already gone
        }
}

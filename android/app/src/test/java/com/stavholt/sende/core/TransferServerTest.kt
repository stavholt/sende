package com.stavholt.sende.core

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.file.Files
import kotlin.random.Random

class TransferServerTest {
    private lateinit var dir: File
    private lateinit var server: TransferServer
    private lateinit var backend: FakeBackend
    private val pin = "4321"
    private val chunk = 1000L

    class FakePart(val file: File) : PartFile {
        val raf = RandomAccessFile(file, "rw")
        override fun write(buf: ByteBuffer, pos: Long) {
            var p = pos
            while (buf.hasRemaining()) p += raf.channel.write(buf, p)
        }
        override fun close() = raf.close()
    }

    class FakeBackend(val dir: File, override var mode: String) : Backend {
        override val deviceName = "Test Phone"
        val out = mutableListOf<OutFile>()
        val data = HashMap<String, ByteArray>()
        override fun outbox() = out.toList()
        override fun openRead(file: OutFile, offset: Long): InputStream =
            ByteArrayInputStream(data[file.id]!!).also { it.skip(offset) }
        override fun alreadySaved(dir: String, name: String, size: Long) = File(this.dir, name).let { it.exists() && it.length() == size }
        var parts = 0
        val lastDirs = mutableListOf<String>()
        override fun createPart(dir: String, name: String, size: Long): PartFile {
            lastDirs.add(dir)
            return FakePart(File(this.dir, "$name.${parts++}.part"))
        }
        val journal = HashMap<String, Pair<File, Set<Int>>>()
        override fun resume(key: String) = journal[key]?.let { Resumed(FakePart(it.first), it.second) }
        override fun remember(key: String, part: PartFile, have: Set<Int>) { journal[key] = (part as FakePart).file to have.toSet() }
        override fun forget(key: String) { journal.remove(key) }
        val notes = mutableListOf<TextItem>()
        val keys = mutableMapOf<String, String>()
        override val deviceId = "phone-1"
        override fun isTrusted(key: String) = key in keys
        override fun trust(key: String, name: String) { keys[key] = name }
        override fun thumbnail(file: OutFile) = if (file.id == "p1") "tiny".toByteArray() else null
        override fun jpeg(file: OutFile) = if (file.id == "p1") "as jpg".toByteArray() else null
        override fun texts() = notes.toList()
        override fun writeZip(file: OutFile, out: java.io.OutputStream, onBytes: (Int) -> Unit) {
            val z = java.util.zip.ZipOutputStream(out)
            z.setLevel(0)
            for (n in listOf("a.txt", "sub/b.txt")) {
                z.putNextEntry(java.util.zip.ZipEntry(n)); z.write(data[n]!!); z.closeEntry(); onBytes(data[n]!!.size)
            }
            z.finish()
        }
        override fun commit(part: PartFile, name: String, mtimeMs: Long): Saved {
            val p = part as FakePart
            p.close()
            var target = File(dir, name)
            var k = 1
            while (target.exists()) target = File(dir, "${name.substringBeforeLast('.')} (${k++}).${name.substringAfterLast('.')}")
            p.file.renameTo(target)
            return Saved(target.name)
        }
        override fun discard(part: PartFile) { (part as FakePart).close(); part.file.delete() }
    }

    @Before
    fun setUp() {
        dir = Files.createTempDirectory("pt").toFile()
        backend = FakeBackend(dir, "receive")
        server = TransferServer(backend, pin, "<html>page</html>".toByteArray(), chunk)
        server.start(0)
    }

    @After
    fun tearDown() {
        server.stop()
        dir.deleteRecursively()
    }

    private data class Resp(val code: Int, val body: String, val bytes: ByteArray, val headers: Map<String, String>)

    private fun req(method: String, path: String, params: Map<String, Any> = emptyMap(), body: ByteArray? = null,
                    headers: Map<String, String> = emptyMap(), withPin: Boolean = true): Resp {
        val all = LinkedHashMap<String, Any>(params)
        if (withPin) all["p"] = pin
        val q = all.entries.joinToString("&") { "${it.key}=" + URLEncoder.encode(it.value.toString(), "UTF-8") }
        val c = URL("http://127.0.0.1:${server.port}$path" + (if (q.isEmpty()) "" else "?$q")).openConnection() as HttpURLConnection
        c.requestMethod = method
        headers.forEach { (k, v) -> c.setRequestProperty(k, v) }
        if (body != null) {
            c.doOutput = true
            c.setFixedLengthStreamingMode(body.size)
            c.outputStream.use { it.write(body) }
        } else if (method == "POST" || method == "PUT") {
            c.doOutput = true
            c.setFixedLengthStreamingMode(0)
            c.outputStream.close()
        }
        val code = c.responseCode
        val bytes = (if (code < 400) c.inputStream else c.errorStream)?.use { it.readBytes() } ?: ByteArray(0)
        val h = c.headerFields.filterKeys { it != null }.mapValues { it.value.joinToString(",") }.mapKeys { it.key.lowercase() }
        return Resp(code, String(bytes), bytes, h)
    }

    @Test
    fun pageIsOpenButApiNeedsPin() {
        assertEquals(200, req("GET", "/", withPin = false).code)
        assertEquals(403, req("GET", "/api/ping", withPin = false).code)
        val ok = req("GET", "/api/ping")
        assertEquals(200, ok.code)
        assertTrue(ok.body.contains("\"mode\":\"receive\""))
        assertTrue(ok.body.contains("\"device\":\"Test Phone\""))
        assertTrue(server.lastClientMs > 0)
    }

    @Test
    fun uploadOutOfOrderThenResumeAndFinish() {
        val data = Random(1).nextBytes(2500) // 3 pieces: 1000, 1000, 500
        val f = mapOf("name" to "clip.mp4", "size" to data.size)
        val s = req("POST", "/api/start", f)
        assertEquals("{\"done\":false,\"chunk\":1000,\"have\":[]}", s.body)

        assertEquals(200, req("PUT", "/api/chunk", f + ("i" to 2), data.copyOfRange(2000, 2500)).code)
        assertEquals(200, req("PUT", "/api/chunk", f + ("i" to 0), data.copyOfRange(0, 1000)).code)

        // Connection drop: phone asks again and is told what's already there.
        assertEquals("{\"done\":false,\"chunk\":1000,\"have\":[0,2]}", req("POST", "/api/start", f).body)
        assertEquals("{\"ok\":false,\"missing\":1}", req("POST", "/api/finish", f).body)

        assertEquals(200, req("PUT", "/api/chunk", f + ("i" to 1), data.copyOfRange(1000, 2000)).code)
        assertEquals("{\"ok\":true,\"saved\":\"clip.mp4\"}", req("POST", "/api/finish", f).body)
        assertArrayEquals(data, File(dir, "clip.mp4").readBytes())

        val t = server.transfers.single()
        assertEquals(State.DONE, t.state)
        assertEquals(2500L, t.bytes.get())

        // Sending the same file again is skipped.
        assertEquals("{\"done\":true}", req("POST", "/api/start", f).body)
    }

    @Test
    fun rejectsBadPieces() {
        val f = mapOf("name" to "a.bin", "size" to 1500)
        req("POST", "/api/start", f)
        assertEquals(400, req("PUT", "/api/chunk", f + ("i" to 0), ByteArray(999)).code)
        assertEquals(400, req("PUT", "/api/chunk", f + ("i" to 5), ByteArray(500)).code)
        assertEquals(400, req("PUT", "/api/chunk", f + ("i" to "x"), ByteArray(500)).code)
        assertEquals(400, req("POST", "/api/start", mapOf("name" to "a.bin", "size" to -1)).code)
    }

    @Test
    fun emptyFileAndUnsafeNames() {
        val f = mapOf("name" to "../../evil:name?.txt", "size" to 0)
        req("POST", "/api/start", f)
        assertEquals("{\"ok\":true,\"saved\":\"evil_name_.txt\"}", req("POST", "/api/finish", f).body)
        assertTrue(File(dir, "evil_name_.txt").exists())
        assertEquals("file", safeName(" .. "))
        assertEquals("a_b.jpg", safeName("C:\\x\\a|b.jpg"))
    }

    @Test
    fun uploadsRefusedInSendMode() {
        backend.mode = "send"
        assertEquals(409, req("POST", "/api/start", mapOf("name" to "x", "size" to 1)).code)
    }

    @Test
    fun downloadWholeAndRange() {
        backend.mode = "send"
        val data = Random(2).nextBytes(5000)
        backend.out.add(OutFile("f1", "Holiday photo.jpg", data.size.toLong(), "image/jpeg"))
        backend.data["f1"] = data

        val list = req("GET", "/api/outbox")
        assertTrue(list.body.contains("\"name\":\"Holiday photo.jpg\""))
        assertTrue(list.body.contains("\"sent\":0"))

        val all = req("GET", "/dl/f1")
        assertEquals(200, all.code)
        assertArrayEquals(data, all.bytes)
        assertEquals("image/jpeg", all.headers["content-type"])
        assertTrue(all.headers["content-disposition"]!!.contains("filename*=UTF-8''Holiday%20photo.jpg"))

        val part = req("GET", "/dl/f1", headers = mapOf("Range" to "bytes=1000-1999"))
        assertEquals(206, part.code)
        assertArrayEquals(data.copyOfRange(1000, 2000), part.bytes)
        assertEquals("bytes 1000-1999/5000", part.headers["content-range"])

        val tail = req("GET", "/dl/f1", headers = mapOf("Range" to "bytes=-100"))
        assertArrayEquals(data.copyOfRange(4900, 5000), tail.bytes)

        assertEquals(416, req("GET", "/dl/f1", headers = mapOf("Range" to "bytes=6000-")).code)
        assertEquals(404, req("GET", "/dl/nope").code)

        assertEquals(5000L, server.sentBytes("f1"))
        assertTrue(req("GET", "/api/outbox").body.contains("\"sent\":5000"))
        assertEquals(State.DONE, server.transfers.single().state)
    }

    @Test
    fun manyRequestsOnOneKeepAliveConnection() {
        repeat(50) { assertEquals(200, req("GET", "/api/ping").code) }
    }

    @Test
    fun manyDifferentWrongPinsBlockTheAddress() {
        val codes = (1..10).toList().parallelStream()
            .map { req("GET", "/api/ping", mapOf("p" to "9${100 + it}"), withPin = false).code }.toList()
        assertTrue(codes.all { it == 403 })
        assertEquals(403, req("GET", "/api/ping").code) // even the right PIN, until the session restarts
    }

    @Test
    fun oldPageRepeatingOneStalePinIsNotBlocked() {
        (1..15).toList().parallelStream().forEach { req("GET", "/api/ping", mapOf("p" to "9999"), withPin = false) }
        assertEquals(200, req("GET", "/api/ping").code)
    }

    private fun send(name: String, data: ByteArray, pieces: List<Int>, extra: Map<String, Any> = emptyMap()) {
        val f = mapOf<String, Any>("name" to name, "size" to data.size) + extra
        req("POST", "/api/start", f)
        for (i in pieces) assertEquals(200, req("PUT", "/api/chunk", f + ("i" to i), data.copyOfRange(i * 1000, minOf(data.size, i * 1000 + 1000))).code)
    }

    @Test
    fun halfReceivedFileContinuesAfterRestart() {
        val data = Random(5).nextBytes(3500)
        val f = mapOf("name" to "big.mov", "size" to data.size)
        send("big.mov", data, listOf(0, 2), mapOf("c" to "phoneA"))
        server.stop()

        server = TransferServer(backend, pin, ByteArray(0), chunk)
        server.start(0)
        // Same file, even if the page now has another id.
        assertEquals("{\"done\":false,\"chunk\":1000,\"have\":[0,2]}", req("POST", "/api/start", f + ("c" to "phoneB")).body)
        assertEquals(2000L, server.transfers.single().bytes.get())
        send("big.mov", data, listOf(1, 3), mapOf("c" to "phoneB"))
        assertTrue(req("POST", "/api/finish", f + ("c" to "phoneB")).body.contains("\"ok\":true"))
        assertArrayEquals(data, File(dir, "big.mov").readBytes())
        assertTrue(backend.journal.isEmpty())
    }

    @Test
    fun twoPhonesSendingSameNameAndSizeDontMix() {
        val a = Random(6).nextBytes(1500)
        val b = Random(7).nextBytes(1500)
        val f = mapOf("name" to "IMG_1.jpg", "size" to 1500)
        send("IMG_1.jpg", a, listOf(0), mapOf("c" to "A"))
        send("IMG_1.jpg", b, listOf(0, 1), mapOf("c" to "B"))
        send("IMG_1.jpg", a, listOf(1), mapOf("c" to "A"))
        req("POST", "/api/finish", f + ("c" to "A"))
        req("POST", "/api/finish", f + ("c" to "B"))
        assertArrayEquals(a, File(dir, "IMG_1.jpg").readBytes())
        assertArrayEquals(b, File(dir, "IMG_1 (1).jpg").readBytes())
        assertEquals(listOf("A", "B"), server.clients.map { it.id })
    }

    @Test
    fun eachPhoneHasItsOwnDownloadProgress() {
        backend.mode = "send"
        backend.out.add(OutFile("f1", "x.bin", 2000, "application/octet-stream"))
        backend.data["f1"] = Random(8).nextBytes(2000)
        val finished = java.util.Collections.synchronizedList(mutableListOf<String>())
        server.onDone = { finished.add(it.client) }
        assertArrayEquals(backend.data["f1"], req("GET", "/dl/f1", mapOf("c" to "A")).bytes)
        req("GET", "/dl/f1", mapOf("c" to "A")) // downloading again doesn't count twice
        assertTrue(req("GET", "/api/outbox", mapOf("c" to "A")).body.contains("\"sent\":2000,\"done\":true"))
        assertTrue(req("GET", "/api/outbox", mapOf("c" to "B")).body.contains("\"sent\":0,\"done\":false"))
        assertEquals(listOf("A"), finished)
    }

    @Test
    fun folderArrivesAsAZip() {
        backend.mode = "send"
        backend.data["a.txt"] = "hello".toByteArray()
        backend.data["sub/b.txt"] = Random(9).nextBytes(5000)
        backend.out.add(OutFile("d1", "Holiday", 5005, "application/zip", files = 2))
        val r = req("GET", "/dl/d1", mapOf("c" to "A"))
        assertTrue(r.headers["content-disposition"]!!.contains("Holiday.zip"))
        val z = java.util.zip.ZipInputStream(ByteArrayInputStream(r.bytes))
        val got = generateSequence { z.nextEntry }.associate { it.name to z.readBytes() }
        assertEquals(setOf("a.txt", "sub/b.txt"), got.keys)
        assertArrayEquals(backend.data["sub/b.txt"], got["sub/b.txt"])
        assertEquals(State.DONE, server.transfers.single().state)
    }

    @Test
    fun foldersFromTheOtherSideStayInsideOurs() {
        send("a.txt", ByteArray(10), listOf(0), mapOf("dir" to "Trip/Day 1"))
        send("b.txt", ByteArray(10), listOf(0), mapOf("dir" to "../../etc/./x"))
        assertEquals(listOf("Trip/Day 1", "etc/x"), backend.lastDirs)
        assertEquals("", safeDir("../.."))
    }

    @Test
    fun textGoesBothWays() {
        assertEquals(200, req("POST", "/api/text", body = " https://example.com/ä ".toByteArray()).code)
        assertEquals("https://example.com/ä", server.received.single().text)
        assertEquals(400, req("POST", "/api/text", body = "  ".toByteArray()).code)
        assertEquals(413, req("POST", "/api/text", body = ByteArray(200_001) { 65 }).code)
        backend.notes.add(TextItem("n1", "say \"hi\"\n</script>"))
        backend.mode = "send"
        assertTrue(req("GET", "/api/outbox").body.contains("\"texts\":[{\"id\":\"n1\",\"text\":\"say \\\"hi\\\"\\n</script>\"}]"))
        assertEquals(409, req("POST", "/api/text", body = "x".toByteArray()).code)
    }

    @Test
    fun rememberedComputerNeedsNoPin() {
        backend.mode = "both"
        val key = "k".repeat(40)
        assertEquals(403, req("GET", "/api/ping", mapOf("k" to key), withPin = false).code)
        assertEquals(403, req("POST", "/api/trust", mapOf("key" to key), withPin = false).code)
        assertEquals(400, req("POST", "/api/trust", mapOf("key" to "short")).code)
        assertEquals(200, req("POST", "/api/trust", mapOf("key" to key, "name" to "My PC")).code)
        val r = req("GET", "/api/ping", mapOf("k" to key), withPin = false)
        assertTrue(r.body, r.body.contains("\"id\":\"phone-1\",\"remembered\":true"))
        assertEquals("My PC", backend.keys[key])
        // Only while the phone is waiting for a computer.
        backend.mode = "send"
        assertEquals(403, req("GET", "/api/ping", mapOf("k" to key), withPin = false).code)
        assertEquals(409, req("POST", "/api/trust", mapOf("key" to key)).code)
    }

    @Test
    fun previewsAndPickedFiles() {
        backend.mode = "send"
        for ((id, name) in listOf("p1" to "IMG.HEIC", "p2" to "img.heic", "p3" to "c.pdf")) {
            backend.out.add(OutFile(id, name, 3000, if (id == "p3") "application/pdf" else "image/heic"))
            backend.data[id] = Random(id.hashCode()).nextBytes(3000)
        }
        val list = req("GET", "/api/outbox", mapOf("c" to "A")).body
        assertTrue(list.contains("\"thumb\":true,\"heic\":true") && list.contains("\"thumb\":false,\"heic\":false"))
        assertEquals("tiny", req("GET", "/thumb/p1").body)
        assertEquals(404, req("GET", "/thumb/p2").code)
        assertEquals("inline", req("GET", "/dl/p1", mapOf("c" to "A", "view" to "1")).headers["content-disposition"])
        assertEquals(0, server.transfers.size) // only looked at
        val jpg = req("GET", "/jpg/p1", mapOf("c" to "B"))
        assertEquals("as jpg", jpg.body)
        assertTrue(jpg.headers["content-disposition"]!!.contains("IMG.jpg"))
        assertEquals(State.DONE, server.transfers.single().state)

        val r = req("GET", "/zip", mapOf("c" to "A", "ids" to "p1,p2,nope"))
        val z = java.util.zip.ZipInputStream(ByteArrayInputStream(r.bytes))
        val got = generateSequence { z.nextEntry }.associate { it.name to z.readBytes() }
        assertEquals(setOf("IMG.HEIC", "img (1).heic"), got.keys) // Windows can't hold both names
        assertArrayEquals(backend.data["p2"], got["img (1).heic"])
        assertEquals(2, server.transfers.count { it.client == "A" && it.state == State.DONE })
        assertEquals(404, req("GET", "/zip", mapOf("ids" to "nope")).code)
    }

    @Test
    fun computerFindsThePhone() {
        val b = Beacon("phone-1", "Maria's \"A15\"", 8775, listenOn = 0)
        assertTrue(b.start())
        java.net.DatagramSocket().use { s ->
            s.soTimeout = 3000
            fun ask(text: String) = s.send(java.net.DatagramPacket(text.toByteArray(), text.length, java.net.InetAddress.getLoopbackAddress(), b.localPort))
            ask("who?")
            ask("Sende?")
            val p = java.net.DatagramPacket(ByteArray(500), 500)
            s.receive(p)
            assertEquals("{\"sende\":1,\"id\":\"phone-1\",\"name\":\"Maria's \\\"A15\\\"\",\"port\":8775}", String(p.data, 0, p.length))
        }
        b.stop()
    }
}

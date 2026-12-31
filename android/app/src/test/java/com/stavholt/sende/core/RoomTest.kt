package com.stavholt.sende.core

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.InputStream
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.random.Random

/** Two phones in a room, through a stand-in for the real server that behaves the same way. */
class RoomTest {
    class Relay {
        val server = ServerSocket(0)
        val inside = CopyOnWriteArrayList<Guest>()
        val passed = CopyOnWriteArrayList<ByteArray>()
        @Volatile var change: (ByteArray) -> ByteArray = { it }
        inner class Guest(val s: Socket, val me: String) {
            fun send(kind: Int, d: ByteArray) = synchronized(this) {
                val o = s.getOutputStream()
                o.write(0x80 or kind)
                if (d.size < 126) o.write(d.size) else if (d.size < 65536) { o.write(126); o.write(d.size shr 8); o.write(d.size) } else { o.write(127); for (i in 7 downTo 0) o.write((d.size.toLong() ushr (8 * i)).toInt()) }
                o.write(d); o.flush()
            }
        }
        init { Thread { while (!server.isClosed) try { server.accept().let { s -> Thread { try { serve(s) } catch (_: Exception) {} }.start() } } catch (_: Exception) {} }.start() }
        fun drop() = inside.toList().forEach { it.s.close() }
        private fun InputStream.exactly(n: Int) = ByteArray(n).also { var at = 0; while (at < n) { val r = read(it, at, n - at); if (r < 0) throw java.io.EOFException(); at += r } }
        private fun serve(s: Socket) {
            val i = s.getInputStream().buffered()
            val lines = ArrayList<String>()
            while (true) { val sb = StringBuilder(); while (true) { val c = i.read(); if (c < 0) return; if (c == 10) break; if (c != 13) sb.append(c.toChar()) }; if (sb.isEmpty()) break; lines.add("$sb") }
            val key = lines.first { it.startsWith("Sec-WebSocket-Key") }.substringAfter(": ")
            val accept = Base64.getEncoder().encodeToString(java.security.MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
            s.getOutputStream().write("HTTP/1.1 101 X\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
            val g = Guest(s, lines[0].substringAfter("me=").substringBefore(' '))
            if (lines[0].contains("role=join") && inside.none { it.me != g.me } && !everMade) { g.send(8, byteArrayOf((4004 shr 8).toByte(), 4004.toByte())); return }
            everMade = true
            inside.filter { it.me == g.me }.forEach { it.s.close(); inside.remove(it) }
            inside.add(g)
            if (inside.size == 2) inside.forEach { it.send(1, "{\"s\":\"ready\"}".toByteArray()) } else g.send(1, "{\"s\":\"waiting\"}".toByteArray())
            try {
                while (true) {
                    val op = i.read() and 15
                    var len = (i.read() and 127).toLong()
                    if (len == 126L) len = i.exactly(2).fold(0L) { a, b -> a shl 8 or (b.toLong() and 255) } else if (len == 127L) len = i.exactly(8).fold(0L) { a, b -> a shl 8 or (b.toLong() and 255) }
                    val mask = i.exactly(4)
                    val d = i.exactly(len.toInt())
                    for (n in d.indices) d[n] = (d[n].toInt() xor mask[n and 3].toInt()).toByte()
                    if (op == 9) { g.send(10, d); continue }
                    if (passed.size < 5000) passed.add(d)
                    inside.filter { it !== g }.forEach { try { it.send(op, if (op == 2) change(d) else d) } catch (_: Exception) {} }
                }
            } finally { if (inside.remove(g)) inside.forEach { try { it.send(1, "{\"s\":\"left\"}".toByteArray()) } catch (_: Exception) {} }; s.close() }
        }
        @Volatile var everMade = false
    }

    private lateinit var dir: File
    private val relay = Relay()
    private val open = ArrayList<RoomLink>()
    @Before fun setUp() { dir = Files.createTempDirectory("room").toFile() }
    @After fun tearDown() { open.forEach { it.stop() }; Thread.sleep(50); relay.server.close(); dir.deleteRecursively() }

    private fun phone(name: String, create: Boolean, rules: Rules = AskingTest.MyRules()): Pair<RoomLink, TransferServerTest.FakeBackend> {
        val b = TransferServerTest.FakeBackend(File(dir, name).apply { mkdirs() }, "both")
        return RoomLink("ws://127.0.0.1:${relay.server.localPort}", "ABCDE", create, b, name, rules, 50, 5000).start().also { open.add(it) } to b
    }
    private fun until(ms: Long = 8000, what: () -> Boolean) { val end = System.currentTimeMillis() + ms; while (!what()) { if (System.currentTimeMillis() > end) fail("waited too long: " + open.map { "${it.phase} ${it.why} ${it.transfers.map { t -> "${t.name} ${t.state} ${t.bytes}" }}" }); Thread.sleep(10) } }
    private fun meet(a: RoomLink, b: RoomLink) {
        until { a.phase == RoomLink.Phase.CHECK && b.phase == RoomLink.Phase.CHECK }
        assertEquals(a.check, b.check)
        a.agree(true)
        until { a.phase == RoomLink.Phase.THEIR_TURN }
        b.agree(true)
        until { a.phase == RoomLink.Phase.READY && b.phase == RoomLink.Phase.READY }
    }
    private fun TransferServerTest.FakeBackend.offer(id: String, name: String, d: ByteArray) { data[id] = d; out.add(OutFile(id, name, d.size.toLong(), "x/y")) }

    @Test fun filesAndTextGoBothWaysAndTheServerSeesNothing() {
        val (a, ab) = phone("Ali", true)
        until { a.phase == RoomLink.Phase.WAITING }
        val (b, bb) = phone("Sara", false)
        until { b.phase == RoomLink.Phase.CHECK }
        val secret = "meet me at the lake ".repeat(200).toByteArray()
        ab.offer("f1", "lake.txt", secret); ab.offer("f2", "none.txt", ByteArray(0)); ab.notes.add(TextItem("n", "hello Sara"))
        Thread.sleep(300)
        assertNull("nothing is even offered before both compared the number", b.offers.waiting())
        meet(a, b)
        assertEquals("Ali" to "Sara", b.peerName to a.peerName)
        until { b.offers.waiting() != null }
        val o = b.offers.waiting()!!
        assertEquals("Ali", o.from); assertEquals(2, o.files.size); assertEquals(0, bb.parts)
        b.offers.answer(o.id, true)
        bb.offer("g1", "photo.jpg", Random(2).nextBytes(700_000))
        until { a.offers.waiting() != null }
        a.offers.answer(a.offers.waiting()!!.id, true)
        until { a.transfers.size == 3 && a.transfers.all { it.state == State.DONE } && b.transfers.all { it.state == State.DONE } }
        assertArrayEquals(secret, File(dir, "Sara/lake.txt").readBytes())
        assertArrayEquals(bb.data["g1"], File(dir, "Ali/photo.jpg").readBytes())
        assertEquals("hello Sara", b.received[0].text)
        assertTrue(relay.passed.none { String(it, Charsets.ISO_8859_1).let { s -> "lake" in s || "Ali" in s || "hello Sara" in s } })
        b.stop()
        until { a.phase == RoomLink.Phase.ENDED && a.why == RoomLink.Why.LEFT }
    }

    @Test fun continuesAfterTheConnectionDrops() {
        val (a, ab) = phone("Ali", true); until { a.phase == RoomLink.Phase.WAITING }
        val (b, _) = phone("Sara", false)
        meet(a, b)
        val number = a.check
        val big = Random(3).nextBytes(40_000_000)
        ab.offer("f1", "film.mp4", big)
        until { b.offers.waiting() != null }
        relay.drop() // before the answer
        b.offers.answer(b.offers.waiting()!!.id, true)
        until { b.transfers.firstOrNull()?.let { it.bytes.get() > 10_000_000 } == true }
        relay.drop() // in the middle
        val at = b.transfers[0].bytes.get()
        until(15_000) { b.transfers[0].state == State.DONE && a.transfers[0].state == State.DONE }
        assertArrayEquals(big, File(dir, "Sara/film.mp4").readBytes())
        assertTrue("went on from where it was", at < 40_000_000 && b.totalBytes.get() < 41_000_000)
        assertTrue(number.isNotEmpty() && a.phase == RoomLink.Phase.READY)
    }

    @Test fun decliningPinAndTampering() {
        val (a, ab) = phone("Ali", true); until { a.phase == RoomLink.Phase.WAITING }
        val (b, _) = phone("Sara", false, AskingTest.MyRules(senderPin = "7788"))
        meet(a, b)
        ab.offer("f1", "x.txt", ByteArray(10))
        until { a.needsPin }
        assertNull(b.offers.waiting())
        a.givePin("0000")
        until { a.needsPin && a.wrongPin }
        a.givePin("7788")
        until { b.offers.waiting() != null }
        b.offers.answer(b.offers.waiting()!!.id, false)
        until { a.transfers[0].state == State.FAILED }
        assertFalse(File(dir, "Sara/x.txt").exists())
        // A server that changes a message is caught at once.
        relay.change = { d -> d.clone().also { it[it.size / 2] = (it[it.size / 2] + 1).toByte() } }
        ab.offer("f2", "y.txt", ByteArray(10))
        until { b.phase == RoomLink.Phase.ENDED && b.why == RoomLink.Why.UNSAFE }
    }

    @Test fun codes() {
        repeat(200) { assertTrue(RoomLink.newCode().let { it.length == 5 && RoomLink.readCode(it) == it }) }
        assertEquals("ABCDE", RoomLink.readCode(" ab-c de"))
        assertNull(RoomLink.readCode("ABCD")); assertNull(RoomLink.readCode("ABCDO")); assertNull(RoomLink.readCode("AB1DE"))
        val (b, _) = phone("Sara", false)
        until { b.why == RoomLink.Why.NO_ROOM }
    }
}

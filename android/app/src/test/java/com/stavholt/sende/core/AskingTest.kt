package com.stavholt.sende.core

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.File
import java.net.InetAddress
import java.nio.file.Files
import kotlin.random.Random

/** Accept or decline, the sender's PIN, paired devices, and sending from one Sende app to another. */
class AskingTest {
    class MyRules(override var senderPin: String = "", override var autoAccept: Boolean = true, override var open: Boolean = true) : Rules {
        val keys = HashMap<String, ByteArray>()
        override fun pairKey(deviceId: String) = keys[deviceId]
    }

    private lateinit var dir: File
    private lateinit var backend: TransferServerTest.FakeBackend
    private val rules = MyRules()
    private val open = ArrayList<Link>()
    private val paired = ArrayList<String>()

    @Before fun setUp() { dir = Files.createTempDirectory("ask").toFile(); backend = TransferServerTest.FakeBackend(dir, "receive") }
    @After fun tearDown() { open.forEach { it.stop() }; dir.deleteRecursively() }

    private fun page() = TransferServer(backend, "123456", ByteArray(0), 1000, rules).also { it.start(0); open.add(it) }
    private val pairing = Pairing("phone-b", { "B" }) { id, name, key -> paired.add("$id $name"); rules.keys[id] = key }
    private fun inbox() = TransferServer(backend, "", ByteArray(0), 1000, rules, TransferServer.Inbox("sid-12345678", pairing)).also { it.start(0); open.add(it) }

    private fun call(s: TransferServer, method: String, path: String, q: Map<String, String> = emptyMap(), body: ByteArray = ByteArray(0)) =
        MiniHttp.call("127.0.0.1", s.port, method, path, q, body.inputStream(), body.size.toLong())
    private fun refused(code: Int, work: () -> Unit): JSONObject = try { work(); fail("should be refused"); JSONObject() } catch (e: MiniHttp.Refused) { assertEquals(code, e.code); e.json }
    private fun offer(vararg f: Pair<String, Int>, texts: Int = 0) = JSONObject().put("texts", texts).put("files", f.map { JSONObject().put("n", it.first).put("d", "").put("s", it.second) }).toString().toByteArray()
    private fun until(ms: Long = 5000, what: () -> Boolean) { val end = System.currentTimeMillis() + ms; while (!what()) { if (System.currentTimeMillis() > end) fail("waited too long"); Thread.sleep(10) } }

    private fun sender(s: TransferServer, vararg files: Pair<String, ByteArray>, key: ByteArray? = null, mine: Boolean = key != null): Pair<PeerSender, TransferServerTest.FakeBackend> {
        val b = TransferServerTest.FakeBackend(dir, "both")
        files.forEachIndexed { i, (n, d) -> b.out.add(OutFile("f$i", n, d.size.toLong(), "x/y")); b.data["f$i"] = d }
        return PeerSender(b, Peer("sid-12345678", "phone-b", "B", "127.0.0.1", s.port, mine), "phone-a", "A's phone", key, 20, 3).start().also { open.add(it) } to b
    }

    @Test fun nothingIsSavedBeforeItsAccepted() {
        val s = page()
        val q = mapOf("p" to "123456", "c" to "web")
        val f = q + mapOf("name" to "a.jpg", "size" to "3")
        val o = call(s, "POST", "/api/offer", q, offer("a.jpg" to 3, "b.jpg" to 4))
        assertEquals("PENDING", o.getString("answer"))
        assertEquals(listOf("a.jpg", "b.jpg"), s.offers.waiting()!!.files.map { it.name })
        refused(403) { call(s, "PUT", "/api/chunk", f + ("i" to "0"), "abc".toByteArray()) }
        assertEquals(0, backend.parts)
        s.offers.answer(o.getString("id"), true)
        assertEquals("ACCEPTED", call(s, "GET", "/api/offer/" + o.getString("id"), q).getString("answer"))
        call(s, "POST", "/api/start", f)
        call(s, "PUT", "/api/chunk", f + ("i" to "0"), "abc".toByteArray())
        assertTrue(call(s, "POST", "/api/finish", f).getBoolean("ok"))
        // Saying yes to these two isn't yes to something else, or for someone else.
        refused(403) { call(s, "PUT", "/api/chunk", f + mapOf("i" to "0", "name" to "c.jpg"), "abc".toByteArray()) }
        refused(403) { call(s, "PUT", "/api/chunk", f + mapOf("i" to "0", "c" to "other"), "abc".toByteArray()) }
        // Continuing the same files doesn't ask again.
        assertEquals("ACCEPTED", call(s, "POST", "/api/offer", q, offer("b.jpg" to 4)).getString("answer"))
    }

    @Test fun decliningAndLeaving() {
        val s = page()
        val q = mapOf("p" to "123456", "c" to "web")
        repeat(Offers.MAX_DECLINES) {
            val o = call(s, "POST", "/api/offer", q, offer("a.jpg" to 3))
            s.offers.answer(o.getString("id"), false)
            assertEquals("DECLINED", call(s, "GET", "/api/offer/" + o.getString("id"), q).getString("answer"))
        }
        assertEquals("stops asking after three", "DECLINED", call(s, "POST", "/api/offer", q, offer("a.jpg" to 3)).getString("answer"))
        val s2 = page()
        val o = call(s2, "POST", "/api/offer", q, offer("a.jpg" to 3))
        call(s2, "POST", "/api/offer/${o.getString("id")}/cancel", q)
        assertNull(s2.offers.waiting())
    }

    @Test fun olderWindowsAppWaitsForTheAnswer() {
        val s = page()
        val f = mapOf("p" to "123456", "c" to "pc", "name" to "a.jpg", "size" to "3")
        Thread { until { s.offers.waiting() != null }; s.offers.answer(s.offers.waiting()!!.id, true) }.start()
        assertFalse(call(s, "POST", "/api/start", f).getBoolean("done"))
        call(s, "POST", "/api/start", f + ("name" to "next.jpg")) // covered by the same yes
        // A computer that's remembered isn't asked at all.
        val key = "k".repeat(40)
        backend.mode = "both"; backend.keys[key] = "PC"
        call(s, "POST", "/api/start", mapOf("k" to key, "c" to "pc2", "name" to "z.jpg", "size" to "3"))
        rules.autoAccept = false
        Thread { until { s.offers.waiting() != null }; assertTrue(s.offers.waiting()!!.mine); s.offers.answer(s.offers.waiting()!!.id, false) }.start()
        refused(403) { call(s, "POST", "/api/start", mapOf("k" to key, "c" to "pc3", "name" to "y.jpg", "size" to "3")) }
    }

    @Test fun senderPin() {
        rules.senderPin = "2468"
        val s = page()
        val q = mapOf("p" to "123456", "c" to "web")
        assertTrue(refused(401) { call(s, "POST", "/api/offer", q, offer("a.jpg" to 3)) }.getBoolean("pin"))
        refused(401) { call(s, "POST", "/api/offer", q + ("s" to "1111"), offer("a.jpg" to 3)) }
        assertEquals("PENDING", call(s, "POST", "/api/offer", q + ("s" to "2468"), offer("a.jpg" to 3)).getString("answer"))
        val (p, _) = sender(inbox(), "x.bin" to ByteArray(5))
        until { p.phase == PeerSender.Phase.NEEDS_PIN }
        p.givePin("9999")
        until { p.wrongPin && p.phase == PeerSender.Phase.NEEDS_PIN }
        p.givePin("2468")
        until { p.phase == PeerSender.Phase.ASKING }
    }

    @Test fun phoneToPhone() {
        val s = inbox()
        val big = Random(1).nextBytes(5500)
        val (p, b) = sender(s, "clip.mp4" to big, "empty.txt" to ByteArray(0))
        b.notes.add(TextItem("n1", "سلام"))
        until { s.offers.waiting() != null }
        val o = s.offers.waiting()!!
        assertEquals("A's phone", o.from); assertFalse(o.mine); assertEquals(1, o.texts); assertEquals(5500L, o.size)
        assertEquals(PeerSender.Phase.ASKING, p.phase)
        assertEquals(0, backend.parts)
        s.offers.answer(o.id, true)
        until { p.phase == PeerSender.Phase.IDLE }
        assertArrayEquals(big, File(dir, "clip.mp4").readBytes())
        assertTrue(File(dir, "empty.txt").exists())
        assertEquals("سلام", s.received[0].text)
        assertTrue(p.transfers.all { it.state == State.DONE && it.bytes.get() == it.size })
        // More files ask again; declining leaves nothing behind.
        b.data["f9"] = ByteArray(10); b.out.add(OutFile("f9", "more.txt", 10, "x/y"))
        until { s.offers.waiting() != null }
        s.offers.answer(s.offers.waiting()!!.id, false)
        until { p.phase == PeerSender.Phase.DECLINED }
        assertFalse(File(dir, "more.txt").exists())
        // The page, files and PIN routes don't exist here.
        for (r in listOf("/", "/api/ping", "/api/outbox", "/dl/f1")) refused(403) { call(s, "GET", r) }
    }

    @Test fun pairingThenSendingWithoutAsking() {
        val s = inbox()
        val r = Pairing.Request("127.0.0.1", s.port, "phone-a", "A")
        val number = r.begin()
        assertEquals(number, pairing.waiting()!!.check)
        assertEquals("phone-b" to "B", r.peerId to r.peerName)
        refused(403) { r.finish() } // not before the other person agrees
        pairing.waiting()!!.answer = Answer.ACCEPTED
        assertEquals(Answer.ACCEPTED, r.answer())
        val key = r.finish()
        assertEquals(listOf("phone-a A"), paired)
        assertArrayEquals(key, rules.keys["phone-a"])

        rules.open = false // only my devices
        val (stranger, _) = sender(s, "no.txt" to ByteArray(3))
        until { stranger.phase == PeerSender.Phase.HIDDEN }
        val (p, _) = sender(s, "yes.txt" to ByteArray(3), key = key)
        until { p.phase == PeerSender.Phase.IDLE }
        assertTrue(File(dir, "yes.txt").exists())
        assertFalse(File(dir, "no.txt").exists())
        // Someone pretending to be B can't get files: they don't have the key.
        rules.keys["phone-a"] = ByteArray(32); rules.open = true
        val (fooled, _) = sender(s, "secret.txt" to ByteArray(3), key = key)
        until { fooled.phase == PeerSender.Phase.LOST }
        assertFalse(File(dir, "secret.txt").exists())
        rules.keys["phone-a"] = key; rules.autoAccept = false
        sender(s, "ask.txt" to ByteArray(3), key = key)
        until { s.offers.all().any { it.mine && it.answer == Answer.PENDING } }
    }

    @Test fun aSwappedKeyIsNoticed() {
        val s = inbox()
        val a = Handshake()
        val o = call(s, "POST", "/api/pair", mapOf("step" to "1", "id" to "evil-one", "from" to "X", "commit" to a.commit.hex()))
        val other = Handshake()
        refused(403) { call(s, "POST", "/api/pair", mapOf("step" to "2", "pair" to o.getString("pair"), "pub" to other.pub.hex(), "nonce" to other.nonce.hex())) }
        assertNull(pairing.waiting())
        val bad = a.pub.clone().also { it[40] = (it[40] + 1).toByte() }
        try { other.secret(bad); fail("not on the curve") } catch (e: HttpError) {}
    }

    @Test fun whoCanFindMe() {
        val key = randomBytes(32)
        val friend = listOf(Paired("phone-a1", "My tablet", key))
        val read = { m: ByteArray?, mine: List<Paired> -> m?.let { NearbyMessage.read(it, "10.0.0.2", "sid-me-00000", mine, 1) } }
        val all = NearbyMessage.make("sid-a-000000", 5000, Visibility.EVERYONE, "phone-a1", "Ali", emptyList())
        assertEquals("Ali", read(all, emptyList())!!.name)
        val mine = NearbyMessage.make("sid-a-000000", 5000, Visibility.MINE, "phone-a1", "Ali", friend)
        assertFalse("no name is sent", String(mine!!).contains("Ali") || String(mine).contains("phone-a1"))
        assertNull(read(mine, emptyList()))
        assertNull(read(mine, listOf(Paired("phone-a1", "x", randomBytes(32)))))
        assertTrue(read(mine, friend)!!.run { this.mine && name == "My tablet" })
        assertNull(NearbyMessage.make("sid-a-000000", 5000, Visibility.HIDDEN, "phone-a1", "Ali", friend))
        assertNull(NearbyMessage.make("sid-a-000000", 5000, Visibility.MINE, "phone-a1", "Ali", emptyList()))
        for (bad in listOf("", "Sende?", "{}", "{\"sende\":2,\"sid\":\"../../..\",\"port\":80}", "{\"sende\":2,\"sid\":\"sid-a-000000\",\"port\":99999,\"id\":\"phone-a\",\"name\":\"x\"}")) assertNull(read(bad.toByteArray(), emptyList()))
    }

    @Test fun phonesFindEachOther() {
        val radios = ArrayList<Radio>()
        fun radio(sid: String, name: String, port: Int) = Radio(sid, { NearbyMessage.make(sid, 5000, Visibility.EVERYONE, "id-$name-0000", name, emptyList()) }, { emptyList() }, port) { listOf(InetAddress.getByName("127.255.255.255"), InetAddress.getLoopbackAddress()) }.also { assertTrue(it.start()); radios.add(it) }
        val a = radio("sid-a-000000", "A", 28911)
        // One computer can't be two phones on one port everywhere, so B's message is delivered by hand.
        java.net.DatagramSocket().use { s ->
            val m = NearbyMessage.make("sid-b-000000", 6000, Visibility.EVERYONE, "id-B-0000", "B", emptyList())!!
            s.send(java.net.DatagramPacket(m, m.size, InetAddress.getLoopbackAddress(), 28911))
        }
        until { a.peers().isNotEmpty() }
        assertEquals(listOf("B"), a.peers().map { it.name })
        radios.forEach { it.stop() }
    }

    @Test fun numbersLookRandom() {
        val seen = (1..40).map { val a = Handshake(); val b = Handshake(); assertArrayEquals(a.secret(b.pub), b.secret(a.pub)); Handshake.check(a.pub, b.pub, a.nonce, "x") }
        assertTrue(seen.all { it.matches(Regex("\\d{4}")) } && seen.toSet().size > 30)
        assertNotEquals(randomHex(8), randomHex(8))
    }
}

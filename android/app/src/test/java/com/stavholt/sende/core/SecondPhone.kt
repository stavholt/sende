package com.stavholt.sende.core

import java.io.File
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

/**
 * A pretend second phone on the computer, running the same engine, for trying "nearby" with one emulator.
 * Commands on standard input: yes, no, pairyes, pin 1234, quiet, send PORT SID FILE...
 */
fun main(args: Array<String>) {
    val name = args[0]
    val dir = File(args[1]).apply { mkdirs() }
    val backend = TransferServerTest.FakeBackend(dir, "receive")
    val rules = AskingTest.MyRules()
    val pairing = Pairing("pc-phone-0001", { name }) { id, n, key -> rules.keys[id] = key; println("PAIRED $n") }
    val sid = randomHex(8)
    val s = TransferServer(backend, "", ByteArray(0), rules = rules, inbox = TransferServer.Inbox(sid, pairing))
    s.offers.onAsk = { println("ASK ${it.from}: ${it.files.joinToString { f -> f.dir + "/" + f.name + " " + f.size }} texts=${it.texts} mine=${it.mine}") }
    s.offers.onAnswer = { println("ANSWER ${it.answer} mine=${it.mine}") }
    s.onDone = { println("DONE ${it.savedAs?.name} ${sha256(File(dir, it.savedAs!!.name).readBytes()).hex()}") }
    s.start(0)
    var quiet = false
    Thread {
        DatagramSocket().use { u ->
            while (true) {
                if (!quiet) NearbyMessage.make(sid, s.port, Visibility.EVERYONE, "pc-phone-0001", name, rules.keys.map { Paired(it.key, "x", it.value) })!!.let { u.send(DatagramPacket(it, it.size, InetAddress.getLoopbackAddress(), Beacon.PORT)) }
                Thread.sleep(1000)
            }
        }
    }.apply { isDaemon = true }.start()
    println("READY ${s.port}")
    var sender: PeerSender? = null
    for (line in generateSequence(::readLine)) {
        val w = line.trim().split(' ')
        when (w[0]) {
            "yes", "no" -> s.offers.waiting()?.let { s.offers.answer(it.id, w[0] == "yes") }
            "pairyes" -> pairing.waiting()?.let { println("NUMBER ${it.check} from ${it.peerName}"); it.answer = Answer.ACCEPTED }
            "senderpin" -> rules.senderPin = w.getOrElse(1) { "" }
            "pin" -> sender?.givePin(w[1])
            "quiet" -> quiet = !quiet
            "send" -> {
                val b = TransferServerTest.FakeBackend(dir, "send")
                w.drop(3).map(::File).forEachIndexed { i, f -> b.out.add(OutFile("f$i", f.name, f.length(), "x/y")); b.data["f$i"] = f.readBytes() }
                val key = rules.keys.values.firstOrNull()
                val p = PeerSender(b, Peer(w[2], rules.keys.keys.firstOrNull() ?: "?", "Emulator", "127.0.0.1", w[1].toInt(), key != null), "pc-phone-0001", name, key, 500, 3).start()
                sender = p
                Thread { var last: Any? = null; while (last != PeerSender.Phase.IDLE && last != PeerSender.Phase.DECLINED && last != PeerSender.Phase.LOST && last != PeerSender.Phase.HIDDEN) { if (p.phase != last) { last = p.phase; println("SENDER $last ${if (p.wrongPin) "wrong" else ""}") }; Thread.sleep(50) } }.start()
            }
        }
    }
}

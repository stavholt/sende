package com.stavholt.sende.core

import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress

/** What the QR code on a computer says: which computer it is, and a one-time key only that code holds. */
class Invite(val to: String, private val key: ByteArray) {
    fun lock(text: String): String {
        val iv = randomBytes(12)
        val c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        c.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(key, "AES"), javax.crypto.spec.GCMParameterSpec(128, iv))
        return (iv + c.doFinal(text.toByteArray())).hex()
    }

    companion object {
        /** From "http://10.0.0.5:8775/?pin=123456#sende=SID.KEY", or null for any other code. */
        fun read(code: String): Invite? = Regex("^http://[0-9.]+:\\d+/\\?pin=\\d+#sende=([0-9a-f]{16})\\.([0-9a-f]{32})$").find(code.trim())?.let { Invite(it.groupValues[1], it.groupValues[2].unhex()) }
    }
}

/**
 * Lets the Sende app on a computer find this phone. The computer calls "Sende?" to everyone on the
 * Wi-Fi, and the phone answers with its name and port. No code or file is ever sent this way.
 */
class Beacon(private val id: String, private val name: String, private val port: Int, private val listenOn: Int = PORT, private val invite: Invite? = null, private val pin: String = "") {
    private var socket: DatagramSocket? = null
    val localPort: Int get() = socket?.localPort ?: 0

    fun start(): Boolean {
        val s = try {
            DatagramSocket(null).apply { reuseAddress = true; bind(InetSocketAddress(listenOn)) }
        } catch (e: IOException) { return false }
        socket = s
        // After scanning a computer's code, that computer (and nobody else) also gets the PIN, so it connects by itself.
        val more = if (invite == null) "" else ",\"to\":${jstr(invite.to)},\"box\":${jstr(invite.lock(pin))}"
        val answer = "{\"sende\":1,\"id\":${jstr(id)},\"name\":${jstr(name)},\"port\":$port$more}".toByteArray()
        Thread({
            val buf = ByteArray(64)
            while (!s.isClosed) {
                try {
                    val p = DatagramPacket(buf, buf.size)
                    s.receive(p)
                    if (String(p.data, 0, p.length, Charsets.UTF_8) == CALL) s.send(DatagramPacket(answer, answer.size, p.socketAddress))
                } catch (e: IOException) {
                    if (s.isClosed) break
                }
            }
        }, "sende-beacon").apply { isDaemon = true }.start()
        return true
    }

    fun stop() {
        socket?.close()
        socket = null
    }

    companion object {
        const val PORT = 8776
        const val CALL = "Sende?"
    }
}

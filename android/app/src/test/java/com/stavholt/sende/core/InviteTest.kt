package com.stavholt.sende.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

class InviteTest {
    private val sid = "0123456789abcdef"
    private val key = "00112233445566778899aabbccddeeff"

    @Test fun onlyRealComputerCodesCount() {
        assertEquals(sid, Invite.read("http://10.0.0.5:8775/?pin=123456#sende=$sid.$key")!!.to)
        for (bad in listOf("", "https://example.com", "http://10.0.0.1:8775/?pin=123456", "http://evil.com/?pin=1#sende=$sid.$key", "http://10.0.0.1:8775/?pin=1#sende=$sid.xyz")) assertNull(bad, Invite.read(bad))
    }

    @Test fun thePinIsOnlyReadableWithTheCodesKey() {
        val b = Beacon("phone-0001", "Ali", 5000, 0, Invite.read("http://10.0.0.1:1/?pin=1#sende=$sid.$key"), "654321")
        assertTrue(b.start())
        DatagramSocket().use { s ->
            s.soTimeout = 3000
            s.send(DatagramPacket("Sende?".toByteArray(), 6, InetAddress.getLoopbackAddress(), b.localPort))
            val p = DatagramPacket(ByteArray(1500), 1500)
            s.receive(p)
            val j = org.json.JSONObject(String(p.data, 0, p.length))
            assertEquals(sid, j.getString("to"))
            assertTrue("654321" !in j.toString())
            val box = j.getString("box").unhex()
            val c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
            c.init(javax.crypto.Cipher.DECRYPT_MODE, javax.crypto.spec.SecretKeySpec(key.unhex(), "AES"), javax.crypto.spec.GCMParameterSpec(128, box, 0, 12))
            assertEquals("654321", String(c.doFinal(box, 12, box.size - 12)))
        }
        b.stop()
    }
}

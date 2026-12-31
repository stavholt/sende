package com.stavholt.sende.core

import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/** "Make this one of my devices", on the phone that gets asked. The other phone runs [ask]. */
class Pairing(private val myId: String, private val myName: () -> String, private val onPaired: (id: String, name: String, key: ByteArray) -> Unit) {
    class Ask internal constructor(val id: String, val peerId: String, val peerName: String, internal val commit: ByteArray, internal val mine: Handshake) {
        /** Set once both sides have shown their keys. */
        @Volatile var check: String? = null
            internal set
        internal var key: ByteArray? = null
        @Volatile var answer = Answer.PENDING
        internal val madeMs = System.currentTimeMillis()
    }

    private val asks = ConcurrentHashMap<String, Ask>()

    /** The one to show now, or null. */
    fun waiting(): Ask? = asks.values.firstOrNull { it.check != null && it.answer == Answer.PENDING && System.currentTimeMillis() - it.madeMs < LIFE_MS }

    internal fun handle(q: Map<String, String>): JSONObject {
        asks.values.removeIf { System.currentTimeMillis() - it.madeMs > LIFE_MS }
        val ask = { asks[q["pair"] ?: ""] ?: throw HttpError(404, "not found") }
        when (q["step"]) {
            "1" -> {
                if (asks.size >= 4) throw HttpError(429, "Try again in a moment.")
                val a = Ask(randomHex(12), q["id"]!!.take(64), (q["from"] ?: "").take(60), (q["commit"] ?: "").unhex(), Handshake())
                asks[a.id] = a
                return JSONObject().put("pair", a.id).put("pub", a.mine.pub.hex()).put("id", myId).put("name", myName())
            }
            "2" -> {
                val a = ask()
                val pub = (q["pub"] ?: "").unhex()
                val nonce = (q["nonce"] ?: "").unhex()
                if (a.check != null || !Handshake.commitMatches(a.commit, pub, nonce)) throw HttpError(403, "bad key")
                a.key = pairKey(a.mine.secret(pub), a.peerId, myId)
                a.check = Handshake.check(pub, a.mine.pub, nonce, "pair")
                return JSONObject()
            }
            "3" -> return JSONObject().put("answer", ask().answer.name)
            "4" -> {
                val a = ask()
                val key = a.key ?: throw HttpError(409, "too early")
                if (a.answer != Answer.ACCEPTED || !MessageDigest.isEqual((q["mac"] ?: "").unhex(), hmac(key, "done".toByteArray()))) throw HttpError(403, "not paired")
                asks.remove(a.id)
                onPaired(a.peerId, a.peerName, key)
                return JSONObject().put("ok", true)
            }
            "5" -> { asks.remove(q["pair"] ?: ""); return JSONObject() }
        }
        throw HttpError(400, "bad step")
    }

    /** The asking side. Every call blocks, so use it off the main thread. */
    class Request(private val host: String, private val port: Int, private val myId: String, private val myName: String) {
        private val mine = Handshake()
        private var pair = ""
        private var key = ByteArray(0)
        var peerId = ""
            private set
        var peerName = ""
            private set

        /** Returns the number to compare. */
        fun begin(): String {
            val a = call("1", "id" to myId, "from" to myName, "commit" to mine.commit.hex())
            pair = a.getString("pair"); peerId = a.getString("id"); peerName = a.getString("name")
            val pub = a.getString("pub").unhex()
            key = pairKey(mine.secret(pub), myId, peerId)
            call("2", "pub" to mine.pub.hex(), "nonce" to mine.nonce.hex())
            return Handshake.check(mine.pub, pub, mine.nonce, "pair")
        }

        fun answer() = Answer.valueOf(call("3").getString("answer"))

        /** After both people said yes. Returns the shared key. */
        fun finish(): ByteArray { call("4", "mac" to hmac(key, "done".toByteArray()).hex()); return key }

        fun cancel() { try { call("5") } catch (_: Exception) {} }

        private fun call(step: String, vararg q: Pair<String, String>) = MiniHttp.call(host, port, "POST", "/api/pair", mapOf("step" to step, "pair" to pair) + q)
    }

    companion object {
        private const val LIFE_MS = 90_000L
        private fun pairKey(secret: ByteArray, asker: String, asked: String) = derive(secret, ByteArray(0), "sende pair|$asker|$asked")
    }
}

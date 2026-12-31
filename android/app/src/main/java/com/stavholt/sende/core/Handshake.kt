package com.stavholt.sende.core

import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECFieldFp
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Agrees on a secret key between two phones that have never met. Both screens then show the same
 * 4-digit number; if someone were sitting in between, the numbers would differ. The first side
 * commits to its key before seeing the other's, so nobody can search for a matching number.
 */
class Handshake {
    private val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val pub: ByteArray = encode((pair.public as ECPublicKey).w)
    val nonce: ByteArray = randomBytes(16)
    val commit: ByteArray = sha256(pub + nonce)

    fun secret(other: ByteArray): ByteArray = KeyAgreement.getInstance("ECDH").run {
        init(pair.private)
        doPhase(decode(other), true)
        generateSecret()
    }

    companion object {
        private val curve: ECParameterSpec = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }.getParameterSpec(ECParameterSpec::class.java)

        fun commitMatches(commit: ByteArray, pub: ByteArray, nonce: ByteArray) = MessageDigest.isEqual(commit, sha256(pub + nonce))

        /** The number both people compare. */
        fun check(firstPub: ByteArray, secondPub: ByteArray, nonce: ByteArray, about: String): String {
            val h = sha256(firstPub + secondPub + nonce + about.toByteArray())
            val n = BigInteger(1, h.copyOf(8)).mod(BigInteger.valueOf(10_000)).toInt()
            return n.toString().padStart(4, '0')
        }

        private fun fixed(n: BigInteger) = n.toByteArray().let { b -> if (b.size > 32) b.copyOfRange(b.size - 32, b.size) else ByteArray(32 - b.size) + b }

        private fun encode(p: ECPoint) = byteArrayOf(4) + fixed(p.affineX) + fixed(p.affineY)

        private fun decode(b: ByteArray): java.security.PublicKey {
            if (b.size != 65 || b[0] != 4.toByte()) throw HttpError(400, "bad key")
            val x = BigInteger(1, b.copyOfRange(1, 33))
            val y = BigInteger(1, b.copyOfRange(33, 65))
            // A point that isn't on the curve could leak our private key.
            val p = (curve.curve.field as ECFieldFp).p
            if (x >= p || y >= p || y.multiply(y).mod(p) != x.pow(3).add(curve.curve.a.multiply(x)).add(curve.curve.b).mod(p)) throw HttpError(400, "bad key")
            return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), curve))
        }
    }
}

fun sha256(b: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(b)

fun hmac(key: ByteArray, data: ByteArray): ByteArray = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

/** HKDF (RFC 5869) with SHA-256, for keys of up to 32 bytes. */
fun derive(secret: ByteArray, salt: ByteArray, info: String): ByteArray =
    hmac(hmac(if (salt.isEmpty()) ByteArray(32) else salt, secret), info.toByteArray() + 1)

/** Locks and unlocks messages. Each direction has its own key, and messages can't be repeated or reordered. */
class Lock(sendKey: ByteArray, receiveKey: ByteArray) {
    private val send = SecretKeySpec(sendKey, "AES")
    private val receive = SecretKeySpec(receiveKey, "AES")
    private var sent = 0L
    private var got = 0L

    private fun iv(n: Long) = GCMParameterSpec(128, ByteArray(12).also { b -> for (i in 0..7) b[11 - i] = (n ushr (8 * i)).toByte() })

    @Synchronized
    fun seal(kind: Int, data: ByteArray, len: Int = data.size): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.ENCRYPT_MODE, send, iv(sent++))
        val out = ByteArray(1 + len + 16)
        val n = update(byteArrayOf(kind.toByte()), 0, 1, out, 0)
        doFinal(data, 0, len, out, n)
        out
    }

    fun open(message: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, receive, iv(got++))
        doFinal(message)
    }
}

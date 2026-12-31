package com.stavholt.sende.core

import java.io.BufferedInputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.util.Base64
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/** A small WebSocket client (RFC 6455), for rooms. One thread reads; any thread may send. */
class WebSocket(url: String) {
    /** The server ended it, with a reason we can explain. */
    class Closed(val code: Int) : IOException("closed $code")

    private val uri = URI(url)
    private val secure = uri.scheme == "wss"
    private val socket: Socket
    private val input: InputStream
    private val out: OutputStream
    private val sending = Any()

    init {
        val port = if (uri.port > 0) uri.port else if (secure) 443 else 80
        val plain = Socket()
        plain.connect(InetSocketAddress(uri.host, port), 10_000)
        socket = if (!secure) plain else (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(plain, uri.host, port, true).also {
            // Checks that the certificate really belongs to this server.
            (it as SSLSocket).sslParameters = it.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
            it.startHandshake()
        }
        socket.soTimeout = 45_000
        socket.tcpNoDelay = true
        input = BufferedInputStream(socket.getInputStream(), 1 shl 16)
        out = socket.getOutputStream()
        try { hello(port) } catch (e: IOException) { close(); throw e }
    }

    private fun hello(port: Int) {
        val key = Base64.getEncoder().encodeToString(randomBytes(16))
        val host = uri.host + if (uri.port > 0) ":$port" else ""
        out.write(("GET ${uri.rawPath}?${uri.rawQuery ?: ""} HTTP/1.1\r\nHost: $host\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\nUser-Agent: Sende Android\r\n\r\n").toByteArray())
        out.flush()
        val lines = ArrayList<String>()
        while (true) {
            val sb = StringBuilder()
            while (true) { val c = input.read(); if (c < 0) throw EOFException(); if (c == 10) break; if (c != 13) sb.append(c.toChar()); if (sb.length > 8192) throw IOException("bad answer") }
            if (sb.isEmpty()) break
            if (lines.size > 100) throw IOException("bad answer")
            lines.add(sb.toString())
        }
        val code = lines.firstOrNull()?.split(' ')?.getOrNull(1)?.toIntOrNull() ?: throw IOException("bad answer")
        if (code != 101) throw Closed(code)
        val accept = Base64.getEncoder().encodeToString(java.security.MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
        if (lines.none { it.startsWith("sec-websocket-accept:", true) && it.substringAfter(':').trim() == accept }) throw IOException("bad answer")
    }

    fun send(text: String) = frame(1, text.toByteArray())
    fun send(data: ByteArray) = frame(2, data)
    fun ping() = frame(9, ByteArray(0))

    private fun frame(kind: Int, data: ByteArray) {
        val mask = randomBytes(4)
        val head = java.io.ByteArrayOutputStream(14)
        head.write(0x80 or kind)
        when {
            data.size < 126 -> head.write(0x80 or data.size)
            data.size < 65536 -> { head.write(0x80 or 126); head.write(data.size shr 8); head.write(data.size) }
            else -> { head.write(0x80 or 127); for (i in 7 downTo 0) head.write((data.size.toLong() ushr (8 * i)).toInt() and 255) }
        }
        head.write(mask)
        val body = ByteArray(data.size) { (data[it].toInt() xor mask[it and 3].toInt()).toByte() }
        synchronized(sending) { out.write(head.toByteArray()); out.write(body); out.flush() }
    }

    /** The next message: a String or a ByteArray. */
    fun read(): Any {
        var kind = 0
        var whole = ByteArray(0)
        while (true) {
            val a = one()
            val b = one()
            val op = a and 15
            var len = (b and 127).toLong()
            if (len == 126L) len = (one() shl 8 or one()).toLong()
            else if (len == 127L) { len = 0; repeat(8) { len = len shl 8 or one().toLong() } }
            if (len !in 0..MAX || b and 128 != 0) throw IOException("bad message")
            val data = ByteArray(len.toInt())
            var at = 0
            while (at < data.size) { val n = input.read(data, at, data.size - at); if (n < 0) throw EOFException(); at += n }
            when (op) {
                8 -> { val code = if (data.size >= 2) (data[0].toInt() and 255 shl 8) or (data[1].toInt() and 255) else 1005; close(); throw Closed(code) }
                9 -> frame(10, data)
                10 -> {}
                0, 1, 2 -> {
                    if (op != 0) kind = op
                    if (whole.size + data.size > MAX) throw IOException("bad message")
                    whole = if (whole.isEmpty()) data else whole + data
                    if (a and 128 != 0) return if (kind == 1) String(whole) else whole
                }
                else -> throw IOException("bad message")
            }
        }
    }

    private fun one() = input.read().also { if (it < 0) throw EOFException() }

    fun close() { try { socket.close() } catch (_: IOException) {} }

    private companion object { const val MAX = 4L * 1024 * 1024 }
}

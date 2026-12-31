package com.stavholt.sende.core

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URLEncoder

/** Asks another phone's Sende something. Only for phones on the same Wi-Fi; answers are always small. */
object MiniHttp {
    /** The other phone said no, with its reason. [json] has the details. */
    class Refused(val code: Int, val json: JSONObject) : Exception(json.optString("error", "HTTP $code"))

    fun call(
        host: String, port: Int, method: String, path: String, params: Map<String, String>,
        body: InputStream? = null, length: Long = 0, socketMade: (Socket) -> Unit = {}, onBytes: (Int) -> Unit = {},
    ): JSONObject {
        Socket().use { s ->
            socketMade(s)
            s.tcpNoDelay = true
            s.sendBufferSize = 1 shl 20
            s.soTimeout = 60_000
            s.connect(InetSocketAddress(host, port), 5000)
            val out = s.getOutputStream()
            val q = params.entries.joinToString("&") { it.key + "=" + URLEncoder.encode(it.value, "UTF-8") }
            out.write("$method $path?$q HTTP/1.1\r\nHost: sende\r\nUser-Agent: Sende Android\r\nContent-Length: $length\r\nConnection: close\r\n\r\n".toByteArray())
            if (body != null) {
                val buf = ByteArray(1 shl 18)
                var left = length
                try {
                    while (left > 0) {
                        val n = body.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                        if (n < 0) throw IOException("file shorter than expected")
                        out.write(buf, 0, n)
                        left -= n
                        onBytes(n)
                    }
                } catch (e: java.net.SocketException) {
                    // It may have answered "no" before reading everything: see what it said.
                    return answer(BufferedInputStream(s.getInputStream()))
                }
            }
            out.flush()
            return answer(BufferedInputStream(s.getInputStream()))
        }
    }

    private fun answer(input: InputStream): JSONObject {
        fun line(): String {
            val sb = StringBuilder()
            while (true) {
                val c = input.read()
                if (c < 0) throw IOException("connection closed")
                if (c == 10) return sb.toString()
                if (c != 13) sb.append(c.toChar())
                if (sb.length > 4096) throw IOException("bad answer")
            }
        }
        val code = line().split(' ').getOrNull(1)?.toIntOrNull() ?: throw IOException("bad answer")
        var length = 0
        for (n in 0..50) {
            val h = line()
            if (h.isEmpty()) break
            if (h.startsWith("content-length:", ignoreCase = true)) length = h.substringAfter(':').trim().toIntOrNull() ?: 0
        }
        if (length > 1 shl 20) throw IOException("bad answer")
        val b = ByteArray(length)
        var at = 0
        while (at < length) { val n = input.read(b, at, length - at); if (n < 0) throw IOException("connection closed"); at += n }
        val json = try { JSONObject(String(b)) } catch (e: org.json.JSONException) { JSONObject() }
        if (code != 200) throw Refused(code, json)
        return json
    }
}

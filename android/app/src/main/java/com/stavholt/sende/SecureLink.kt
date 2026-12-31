package com.stavholt.sende

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.IOException
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager

/**
 * The encrypted link. Android's own needs the phone to be on someone's Wi-Fi, but here the phone is the hotspot.
 * So the laptop comes in through TLS 1.3, with the one certificate that was paired, and goes on to the debugging
 * port inside the phone. Everyone else is turned away before a single byte is passed on.
 */
object SecureLink {
    const val PORT = 28556
    private const val INSIDE = 5555
    private const val KEY = "sende-link"
    private const val APP = "sende-app"
    private var server: ServerSocket? = null
    private val links = HashSet<Socket>()
    private val waiting = AtomicInteger()

    /** This phone's certificate. The key itself stays in Android's secure storage and can't be read by anyone. */
    @Synchronized fun certificate(): ByteArray {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!store.containsAlias(KEY)) KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
            initialize(KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_SIGN).setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA384).build())
        }.generateKeyPair()
        return store.getCertificate(KEY).encoded
    }

    /** Listens only while there is a laptop to wait for. */
    @Synchronized fun start(c: Context) {
        if (server != null || Guard.laptop(c) == null) return
        val ctx = c.applicationContext
        val tls = try { context(ctx) } catch (e: Exception) { Guard.log(ctx, "The encrypted link couldn’t start: ${e.javaClass.simpleName}"); return }
        val s = try { ServerSocket().apply { reuseAddress = true; bind(InetSocketAddress(PORT), 16) } } catch (e: IOException) { return }
        server = s
        Thread({
            while (true) {
                val raw = try { s.accept() } catch (e: IOException) { if (s.isClosed) break; Thread.sleep(200); continue }
                // Strangers can't keep the user out by holding many connections open.
                if (waiting.incrementAndGet() > 12) { waiting.decrementAndGet(); quietly { raw.close() }; continue }
                Thread({ serve(tls, raw) }, "sende-link").apply { isDaemon = true }.start()
            }
        }, "sende-link-door").apply { isDaemon = true }.start()
    }

    @Synchronized fun stop() {
        server?.let { quietly { it.close() } }; server = null
        val now = synchronized(links) { links.toList().also { links.clear() } }
        for (l in now) quietly { l.close() }
    }

    private fun context(c: Context): SSLContext {
        certificate()
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val mine = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, null) }
        val only = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>?, type: String?) {
                val known = Guard.laptop(c)
                if (known == null || chain.isNullOrEmpty() || !MessageDigest.isEqual(chain[0].encoded, known)) throw CertificateException("Not the paired laptop")
            }
            override fun checkServerTrusted(chain: Array<X509Certificate>?, type: String?) = throw CertificateException()
            override fun getAcceptedIssuers() = arrayOf<X509Certificate>()
        }
        return SSLContext.getInstance("TLSv1.3").apply { init(mine.keyManagers, arrayOf(only), null) }
    }

    private fun serve(tls: SSLContext, raw: Socket) {
        var inside: Socket? = null
        var counted = true
        try {
            raw.tcpNoDelay = true; raw.keepAlive = true; raw.soTimeout = 8000
            val s = tls.socketFactory.createSocket(raw, null, raw.port, true) as SSLSocket
            s.useClientMode = false; s.needClientAuth = true; s.enabledProtocols = arrayOf("TLSv1.3")
            // The laptop says what it wants to talk to: this app, or (saying nothing) the phone's debugging.
            s.sslParameters = s.sslParameters.apply { applicationProtocols = arrayOf(APP) }
            s.startHandshake()
            // Without a certificate there is no session to trust, whatever the library made of it.
            if (s.session.peerCertificates.isEmpty()) throw IOException()
            waiting.decrementAndGet(); counted = false
            raw.soTimeout = 0; s.soTimeout = 0
            if (s.applicationProtocol == APP) {
                val link = LaptopLink.current ?: return
                synchronized(links) { links += raw }
                if (synchronized(this) { server } == null) return // stopped in the meantime
                s.outputStream.write(1); s.outputStream.flush()
                link.accept(Wire(s.inputStream, s.outputStream) { raw.close() })
                return
            }
            val i = Socket().also { inside = it }
            // After a restart Android's debugging is closed. That's not the same as not knowing the laptop.
            try { i.connect(InetSocketAddress("127.0.0.1", INSIDE), 3000) } catch (e: IOException) { s.outputStream.write(2); s.outputStream.flush(); quietly { s.close() }; return }
            i.tcpNoDelay = true
            synchronized(links) { links += raw; links += i }
            if (synchronized(this) { server } == null) throw IOException() // stopped in the meantime
            // Tells the laptop that it's accepted.
            s.outputStream.write(1); s.outputStream.flush()
            val out = Thread({ pass(s, i) }, "sende-link-in").apply { isDaemon = true; start() }
            pass(i, s)
            out.join(2000)
        } catch (_: Exception) {
        } finally {
            if (counted) waiting.decrementAndGet()
            synchronized(links) { links -= raw; inside?.let { links -= it } }
            quietly { raw.close() }; quietly { inside?.close() }
        }
    }

    /** Passes on what arrives until one side ends, and then ends both. */
    private fun pass(from: Socket, to: Socket) {
        val b = ByteArray(1 shl 17)
        try {
            val input = from.getInputStream(); val output = to.getOutputStream()
            while (true) { val n = input.read(b); if (n < 0) break; output.write(b, 0, n); output.flush() }
        } catch (_: IOException) {}
        quietly { from.close() }; quietly { to.close() }
    }

    private inline fun quietly(f: () -> Unit) { try { f() } catch (_: Exception) {} }
    fun text(b: ByteArray): String = Base64.encodeToString(b, Base64.NO_WRAP)
}

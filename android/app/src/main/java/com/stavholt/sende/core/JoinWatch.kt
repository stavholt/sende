package com.stavholt.sende.core

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Notices when another device has joined this phone's own Wi-Fi, so the next QR code can appear by itself. */
object JoinWatch {
    /** Asks every address on the hotspot once. [answers] should give up after a fraction of a second. */
    fun someoneThere(myIp: String, answers: (String) -> Boolean): Boolean {
        val net = myIp.substringBeforeLast('.', "")
        if (net.isEmpty()) return false
        val found = AtomicBoolean()
        val pool = Executors.newFixedThreadPool(48) { r -> Thread(r, "sende-join").apply { isDaemon = true } }
        for (n in 1..254) if ("$net.$n" != myIp) pool.execute { if (!found.get() && answers("$net.$n")) found.set(true) }
        pool.shutdown()
        while (!found.get() && !pool.awaitTermination(50, TimeUnit.MILLISECONDS)) { /* still asking */ }
        pool.shutdownNow()
        return found.get()
    }
}

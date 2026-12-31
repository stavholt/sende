package com.stavholt.sende.core

import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong

/** One file someone wants to send. */
class OfferFile(val dir: String, val name: String, val size: Long) {
    val key = "$dir|$name|$size"
}

enum class Answer { PENDING, ACCEPTED, DECLINED, GONE }

/**
 * "Here is what I'd like to send." Nothing is saved until the person accepts it.
 * [mine] is true for a paired device. [open] is for older Sende apps that don't say everything upfront:
 * accepting covers whatever that device sends until the session ends.
 */
class Offer(val client: String, val from: String, val mine: Boolean, files: List<OfferFile>, val texts: Int = 0, val open: Boolean = false) {
    /** Long and random: knowing it is what allows sending the files in it. */
    val id: String = randomHex(16)
    val files: MutableList<OfferFile> = CopyOnWriteArrayList(files)
    private val keys = ConcurrentHashMap.newKeySet<String>().apply { files.forEach { add(it.key) } }
    @Volatile var answer = Answer.PENDING
        internal set
    /** When the sender last asked about it. A sender that went away isn't waiting any more. */
    @Volatile var seenMs = System.currentTimeMillis()
    val size: Long get() = files.sumOf { it.size }

    fun covers(key: String) = open || key in keys

    internal fun add(f: OfferFile) { if (keys.add(f.key)) files.add(f) }
}

/** What the person chose in Settings about who may send. */
interface Rules {
    /** What a sender must type first, or "". */
    val senderPin: String get() = ""
    /** Save from my own paired devices without asking. */
    val autoAccept: Boolean get() = false
    /** Devices that aren't mine may ask too. */
    val open: Boolean get() = true
    /** The shared key of one of my paired devices, or null. */
    fun pairKey(deviceId: String): ByteArray? = null
}

/** The offers of one session. */
class Offers {
    private val list = CopyOnWriteArrayList<Offer>()
    private val declines = ConcurrentHashMap<String, Int>()
    /** Called for each offer that needs an answer, on a background thread. */
    @Volatile var onAsk: ((Offer) -> Unit)? = null
    /** Called after every answer. */
    @Volatile var onAnswer: ((Offer) -> Unit)? = null

    fun all(): List<Offer> = list.toList()

    fun find(id: String) = list.find { it.id == id }

    /** The one to show now, or null. */
    fun waiting(): Offer? {
        val old = System.currentTimeMillis() - GIVE_UP_MS
        for (o in list) if (o.answer == Answer.PENDING && o.seenMs < old) settle(o, Answer.GONE)
        return list.firstOrNull { it.answer == Answer.PENDING }
    }

    /** [who] is the sender's address: after a few refusals it isn't allowed to keep asking. */
    fun add(o: Offer, who: String, accept: Boolean): Offer {
        if (list.count { it.answer == Answer.PENDING } >= 8) throw HttpError(429, "Too many are asking at once. Try again in a moment.")
        list.add(o)
        when {
            accept -> settle(o, Answer.ACCEPTED)
            (declines[who] ?: 0) >= MAX_DECLINES -> settle(o, Answer.DECLINED)
            else -> { whoAsked[o.id] = who; onAsk?.invoke(o) }
        }
        return o
    }

    private val whoAsked = ConcurrentHashMap<String, String>()

    fun answer(id: String, yes: Boolean) {
        val o = find(id) ?: return
        if (o.answer != Answer.PENDING) return
        val who = whoAsked[id]
        if (who != null) if (yes) declines.remove(who) else declines.merge(who, 1, Int::plus)
        settle(o, if (yes) Answer.ACCEPTED else Answer.DECLINED)
    }

    fun gone(id: String) { find(id)?.let { if (it.answer == Answer.PENDING) settle(it, Answer.GONE) } }

    private fun settle(o: Offer, a: Answer) {
        synchronized(o) {
            if (o.answer != Answer.PENDING) return
            o.answer = a
            (o as Object).notifyAll()
        }
        onAnswer?.invoke(o)
    }

    /** Waits for the person, at most [ms]. */
    fun await(o: Offer, ms: Long): Answer {
        val end = System.currentTimeMillis() + ms
        synchronized(o) {
            while (o.answer == Answer.PENDING) {
                val left = end - System.currentTimeMillis()
                if (left <= 0) break
                o.seenMs = System.currentTimeMillis()
                (o as Object).wait(minOf(left, 1000))
            }
        }
        return o.answer
    }

    companion object {
        private const val GIVE_UP_MS = 12_000L
        const val MAX_DECLINES = 3
    }
}

/** Anything files can move through: this phone's own page, another phone's Sende, or a room. */
interface Link {
    val transfers: MutableList<Transfer>
    val received: MutableList<TextItem>
    val clients: MutableList<Client>
    val totalBytes: AtomicLong
    val lastClientMs: Long
    val offers: Offers
    var onDone: ((Transfer) -> Unit)?
    fun stop()
}

private val secureRandom = SecureRandom()

fun randomBytes(n: Int) = ByteArray(n).also { secureRandom.nextBytes(it) }

fun randomHex(bytes: Int) = randomBytes(bytes).hex()

fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

fun String.unhex(): ByteArray {
    if (length % 2 != 0 || !all { it in '0'..'9' || it in 'a'..'f' }) throw HttpError(400, "bad data")
    return ByteArray(length / 2) { ((this[it * 2].digitToInt(16) shl 4) or this[it * 2 + 1].digitToInt(16)).toByte() }
}

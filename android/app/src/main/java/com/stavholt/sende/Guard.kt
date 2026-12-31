package com.stavholt.sende

import android.content.Context
import android.os.SystemClock
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** What the user decided about the laptop: which one is trusted, what needs a finger first, and what happened. */
object Guard {
    /** The things that wait for a fingerprint, in the words of the question. */
    val GROUPS = linkedMapOf("messages" to "messages, contacts and calls", "files" to "files and photos", "camera" to "screen, camera and microphone")

    private fun prefs(c: Context) = c.getSharedPreferences("guard", Context.MODE_PRIVATE)

    // ------------------------------------------------------------ the one laptop

    fun laptop(c: Context): ByteArray? = prefs(c).getString("laptop", null)?.let { Base64.decode(it, Base64.NO_WRAP) }
    fun laptopName(c: Context): String = prefs(c).getString("laptopName", null) ?: "your laptop"
    fun stopped(c: Context) = prefs(c).getBoolean("stopped", false)

    /** Why this laptop can't be trusted now, or null. Another laptop never takes the place of the first by itself. */
    fun trust(c: Context, cert: ByteArray, name: String): String? {
        if (stopped(c)) return "stopped"
        val now = laptop(c)
        if (now != null && !now.contentEquals(cert)) return "taken"
        if (cert.size !in 100..4000) return "bad"
        if (now == null) { prefs(c).edit().putString("laptop", Base64.encodeToString(cert, Base64.NO_WRAP)).putString("laptopName", name.take(60)).commit(); log(c, "Paired with ${name.take(60)}") }
        return null
    }

    fun stop(c: Context) { prefs(c).edit().putBoolean("stopped", true).remove("laptop").commit(); forget(); log(c, "Emergency stop") }

    /** After the emergency stop, or for another laptop: the next one that has access to this phone's debugging may pair. */
    fun allowNew(c: Context) { prefs(c).edit().putBoolean("stopped", false).remove("laptop").commit(); forget(); log(c, "Pairing allowed again") }

    // ------------------------------------------------------------ a finger first

    fun asks(c: Context, group: String) = prefs(c).getBoolean("ask.$group", true)
    fun setAsks(c: Context, group: String, on: Boolean) { prefs(c).edit().putBoolean("ask.$group", on).apply(); log(c, (if (on) "Fingerprint on for " else "Fingerprint off for ") + GROUPS[group]) }

    private val given = HashSet<String>()
    private var leftAt = 0L

    @Synchronized fun give(group: String) { given += group }
    @Synchronized fun forget() = given.clear()
    @Synchronized fun may(c: Context, group: String) = !asks(c, group) || group in given
    /** A short interruption doesn't mean asking again; being away longer does. */
    @Synchronized fun left() { leftAt = SystemClock.elapsedRealtime() }
    @Synchronized fun back() { if (leftAt > 0 && SystemClock.elapsedRealtime() - leftAt > GRACE) given.clear(); leftAt = 0 }

    fun state(c: Context): JSONObject = JSONObject().put("asks", JSONArray(GROUPS.keys.filter { asks(c, it) })).put("given", synchronized(this) { JSONArray(given.toList()) })

    // ------------------------------------------------------------ what happened

    /** Only when and what kind, never a name, number or text from a message. */
    @Synchronized fun log(c: Context, what: String) {
        val old = history(c).filter { it.first > System.currentTimeMillis() - 90 * 86_400_000L }.takeLast(799)
        val all = JSONArray()
        for ((at, w) in old + (System.currentTimeMillis() to what)) all.put(JSONObject().put("at", at).put("what", w))
        prefs(c).edit().putString("history", all.toString()).apply()
    }
    fun history(c: Context): List<Pair<Long, String>> = try { JSONArray(prefs(c).getString("history", "[]")).let { a -> (0 until a.length()).map { a.getJSONObject(it).run { getLong("at") to getString("what") } } } } catch (e: org.json.JSONException) { emptyList() }
    fun clearHistory(c: Context) = prefs(c).edit().remove("history").apply()

    private const val GRACE = 5 * 60_000L
}

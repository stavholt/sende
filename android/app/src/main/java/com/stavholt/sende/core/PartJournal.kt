package com.stavholt.sende.core

import java.io.File

/** Remembers half-received files, so they can continue after the app was closed. */
class PartJournal(file: File) {
    data class Part(val key: String, val ref: String, val have: Set<Int>, val timeMs: Long)

    private val lines = LineFile(file)
    private val parts = LinkedHashMap<String, Part>()

    init {
        for (r in lines.read()) {
            if (r.size < 4) continue
            val have = r[2].split(',').mapNotNull { it.toIntOrNull() }.toSet()
            parts[r[0]] = Part(r[0], r[1], have, r[3].toLongOrNull() ?: 0)
        }
    }

    @Synchronized fun get(key: String): Part? = parts[key]

    @Synchronized
    fun put(key: String, ref: String, have: Set<Int>, nowMs: Long) {
        parts[key] = Part(key, ref, have.toSet(), nowMs)
        save()
    }

    @Synchronized
    fun remove(key: String) {
        if (parts.remove(key) != null) save()
    }

    /** Takes out and returns everything last touched before [timeMs]. */
    @Synchronized
    fun takeOlderThan(timeMs: Long): List<Part> {
        val old = parts.values.filter { it.timeMs < timeMs }
        old.forEach { parts.remove(it.key) }
        if (old.isNotEmpty()) save()
        return old
    }

    private fun save() = lines.write(parts.values.map { listOf(it.key, it.ref, it.have.sorted().joinToString(","), "${it.timeMs}") })
}

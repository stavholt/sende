package com.stavholt.sende.core

import java.io.File

/** One finished file. [ref] opens a received file; it's empty for sent ones. */
data class HistoryEntry(val timeMs: Long, val name: String, val size: Long, val incoming: Boolean, val peer: String, val ref: String)

/** Finished transfers, newest first. Stays on this phone. */
class History(file: File, private val max: Int = 300) {
    enum class Tab { ALL, RECEIVED, SENT }

    private val lines = LineFile(file)

    @Synchronized
    fun all(): List<HistoryEntry> = lines.read().mapNotNull { r ->
        if (r.size < 6) null
        else HistoryEntry(r[0].toLongOrNull() ?: return@mapNotNull null, r[1], r[2].toLongOrNull() ?: 0, r[3] == "in", r[4], r[5])
    }

    @Synchronized
    fun add(e: HistoryEntry) = save((listOf(e) + all()).take(max))

    @Synchronized
    fun remove(e: HistoryEntry) = save(all() - e)

    @Synchronized
    fun clear() = save(emptyList())

    fun find(tab: Tab, text: String): List<HistoryEntry> = all().filter {
        (tab == Tab.ALL || (tab == Tab.RECEIVED) == it.incoming) && it.name.contains(text.trim(), ignoreCase = true)
    }

    private fun save(list: List<HistoryEntry>) =
        lines.write(list.map { listOf("${it.timeMs}", it.name, "${it.size}", if (it.incoming) "in" else "out", it.peer, it.ref) })
}

package com.stavholt.sende.core

import java.io.File
import java.net.URLDecoder
import java.net.URLEncoder

/** A small table kept in one text file. A damaged line is skipped, never a crash. */
class LineFile(private val file: File) {
    @Synchronized
    fun read(): List<List<String>> = try {
        file.readLines().filter { it.isNotEmpty() }.mapNotNull { line ->
            try { line.split('\t').map { URLDecoder.decode(it, "UTF-8") } } catch (e: IllegalArgumentException) { null }
        }
    } catch (e: java.io.IOException) {
        emptyList()
    }

    @Synchronized
    fun write(rows: List<List<String>>) {
        // Written beside the old file and swapped in, so being closed halfway can't lose everything.
        val tmp = File(file.path + ".tmp")
        try {
            tmp.writeText(rows.joinToString("") { r -> r.joinToString("\t") { URLEncoder.encode(it, "UTF-8") } + "\n" })
            if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
        } catch (_: java.io.IOException) {}
    }
}

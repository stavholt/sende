package com.stavholt.sende.core

/**
 * Decides when a transfer counts as complete: every file is finished and nothing has changed for
 * [quietMs]. The wait covers the short gap between files the other phone sends one after another.
 * Reports each finished batch once.
 */
class CompletionDetector(private val quietMs: Long = 4000) {
    private var last: Triple<Int, Int, Long>? = null
    private var sinceMs = 0L
    private var reported = 0

    fun update(nowMs: Long, total: Int, finished: Int, movedBytes: Long): Boolean {
        val state = Triple(total, finished, movedBytes)
        if (state != last) {
            last = state
            sinceMs = nowMs
        }
        if (total == 0 || finished < total || finished <= reported || nowMs - sinceMs < quietMs) return false
        reported = finished
        return true
    }
}

package com.stavholt.sende.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CompletionTest {
    private val d = CompletionDetector(quietMs = 4000)

    @Test
    fun firesOnceAfterQuietTime() {
        assertFalse(d.update(0, total = 2, finished = 1, movedBytes = 10))
        assertFalse(d.update(1000, 2, 2, 20))
        assertFalse(d.update(4900, 2, 2, 20))
        assertTrue(d.update(5000, 2, 2, 20))
        assertFalse(d.update(9000, 2, 2, 20))
    }

    @Test
    fun gapBetweenFilesSentOneByOneDoesNotFire() {
        // The other phone uploads one file at a time: file 2 appears only after file 1 is saved.
        assertFalse(d.update(0, 1, 1, 10))
        assertFalse(d.update(1500, 2, 1, 15))
        assertFalse(d.update(30_000, 2, 1, 15))
        assertFalse(d.update(31_000, 2, 2, 20))
        assertTrue(d.update(35_000, 2, 2, 20))
    }

    @Test
    fun firesAgainForALaterBatch() {
        d.update(0, 1, 1, 10)
        assertTrue(d.update(4000, 1, 1, 10))
        assertFalse(d.update(5000, 3, 1, 10))
        assertFalse(d.update(6000, 3, 3, 30))
        assertTrue(d.update(10_000, 3, 3, 30))
    }

    @Test
    fun nothingToDoNeverFires() {
        assertFalse(d.update(0, 0, 0, 0))
        assertFalse(d.update(60_000, 0, 0, 0))
        assertFalse(d.update(61_000, 2, 1, 5)) // one file never downloaded
        assertFalse(d.update(600_000, 2, 1, 5))
    }
}

package com.stavholt.sende.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

class StoresTest {
    private fun temp() = File.createTempFile("sende", ".txt").apply { deleteOnExit() }
    private fun entry(n: Int, name: String, incoming: Boolean = true) = HistoryEntry(n.toLong(), name, 10, incoming, "iPhone", "content://x/$n")

    @Test
    fun historyKeepsNewestFirstAndSurvivesReopening() {
        val f = temp()
        val h = History(f, max = 3)
        listOf("a\tb.mp4", "Größe 100%.jpg", "تصویر.png", "new\nline.pdf").forEachIndexed { i, n -> h.add(entry(i, n, i % 2 == 0)) }
        val back = History(f, max = 3).all()
        assertEquals(listOf("new\nline.pdf", "تصویر.png", "Größe 100%.jpg"), back.map { it.name })
        assertEquals(listOf("تصویر.png"), History(f).find(History.Tab.RECEIVED, " ").map { it.name })
        assertEquals(listOf("new\nline.pdf"), History(f).find(History.Tab.SENT, "LINE").map { it.name })
        h.remove(back[0])
        assertEquals(2, History(f).all().size)
        h.clear()
        assertEquals(0, History(f).all().size)
    }

    @Test
    fun damagedFilesAreIgnored() {
        val f = temp()
        f.writeText("garbage\n%%%\t1\n5\tok.txt\t7\tin\tiPhone\t\n")
        assertEquals(listOf("ok.txt"), History(f).all().map { it.name })
        assertEquals(0, History(File("/no/such/dir/x")).all().size)
    }

    @Test
    fun journalRemembersPiecesAndDropsOldOnes() {
        val f = temp()
        PartJournal(f).apply { put("k1", "u1", setOf(3, 0), 100); put("k2", "u2", setOf(1), 900) }
        val j = PartJournal(f)
        assertEquals(setOf(0, 3), j.get("k1")!!.have)
        assertEquals(listOf("u1"), j.takeOlderThan(500).map { it.ref })
        assertNull(PartJournal(f).get("k1"))
        j.remove("k2")
        assertNull(PartJournal(f).get("k2"))
    }
}

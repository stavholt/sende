package com.stavholt.sende.core

import java.util.Random

/** The ways Sende can create its own Wi-Fi. */
enum class WifiKind {
    /** A 5 GHz hotspot. Android 16 and newer. */
    HOTSPOT_5,
    /** A 5 GHz Wi-Fi Direct network, which ordinary phones join like any Wi-Fi. */
    DIRECT_5,
    /** Android's default hotspot, usually 2.4 GHz: slower, but every phone can see it. */
    STANDARD,
}

object WifiPlan {
    /** What to try, in order. Standard is always last, so there's always a way to connect. */
    fun kinds(sdk: Int, has5GHz: Boolean, hasDirect: Boolean, wantFast: Boolean): List<WifiKind> = buildList {
        if (wantFast && has5GHz) {
            if (sdk >= 36) add(WifiKind.HOTSPOT_5)
            if (hasDirect) add(WifiKind.DIRECT_5)
        }
        add(WifiKind.STANDARD)
    }

    private const val LETTERS = "abcdefghijkmnpqrstuvwxyz23456789" // no l, o, 0 or 1

    private fun pick(random: Random, n: Int) = String(CharArray(n) { LETTERS[random.nextInt(LETTERS.length)] })

    const val DIRECT_SUFFIX = "-Sende"

    /** Android requires Wi-Fi Direct names to start with DIRECT- and two letters or digits. */
    fun directName(random: Random) = "DIRECT-" + pick(random, 2) + DIRECT_SUFFIX

    fun password(random: Random) = pick(random, 12)
}

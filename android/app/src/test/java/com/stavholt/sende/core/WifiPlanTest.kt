package com.stavholt.sende.core

import com.stavholt.sende.core.WifiKind.DIRECT_5
import com.stavholt.sende.core.WifiKind.HOTSPOT_5
import com.stavholt.sende.core.WifiKind.STANDARD
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.SecureRandom

class WifiPlanTest {
    private fun kinds(sdk: Int, has5: Boolean = true, direct: Boolean = true, fast: Boolean = true) = WifiPlan.kinds(sdk, has5, direct, fast)

    @Test
    fun fastWaysComeFirstAndStandardIsAlwaysTheLastResort() {
        assertEquals(listOf(HOTSPOT_5, DIRECT_5, STANDARD), kinds(36))
        assertEquals(listOf(DIRECT_5, STANDARD), kinds(35))
        assertEquals(listOf(DIRECT_5, STANDARD), kinds(29))
    }

    @Test
    fun onlyStandardWhenFastIsOffOrImpossible() {
        assertEquals(listOf(STANDARD), kinds(36, fast = false))
        assertEquals(listOf(STANDARD), kinds(36, has5 = false))
        assertEquals(listOf(STANDARD), kinds(33, direct = false))
        assertEquals(listOf(HOTSPOT_5, STANDARD), kinds(36, direct = false))
    }

    @Test
    fun directNameAndPasswordFollowAndroidsRules() {
        val r = SecureRandom()
        repeat(200) {
            assertTrue(WifiPlan.directName(r).matches(Regex("DIRECT-[A-Za-z0-9]{2}-Sende")))
            assertTrue(WifiPlan.password(r).matches(Regex("[a-km-np-z2-9]{12}"))) // no look-alikes: l o 0 1
        }
        assertNotEquals(WifiPlan.password(r), WifiPlan.password(r))
    }
}

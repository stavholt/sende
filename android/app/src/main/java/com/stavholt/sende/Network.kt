package com.stavholt.sende

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.SoftApConfiguration
import android.net.wifi.WifiManager
import android.net.wifi.p2p.WifiP2pConfig
import android.net.wifi.p2p.WifiP2pManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.SparseIntArray
import com.stavholt.sende.core.WifiKind
import com.stavholt.sende.core.WifiPlan
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.SecureRandom

/**
 * The phone's own private Wi-Fi: random name and password, no internet. Tries each of [kinds] in
 * turn (fast 5 GHz first), so a phone that can't do one still gets the next. Main thread only.
 */
class Hotspot(context: Context, private val kinds: List<WifiKind>) {
    private val app = context.applicationContext
    private val wifi = app.getSystemService(WifiManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var cancelled = false
    /** Undoes whatever the current attempt started. */
    private var cleanUp: () -> Unit = {}

    /** [ip] is null when it still has to be looked up. */
    data class Info(val ssid: String, val password: String, val open: Boolean, val fast: Boolean, val ip: String? = null)

    fun start(onReady: (Info) -> Unit, onFail: (Int) -> Unit, onStopped: () -> Unit) = attempt(0, onReady, onFail, onStopped)

    private fun attempt(i: Int, onReady: (Info) -> Unit, onFail: (Int) -> Unit, onStopped: () -> Unit) {
        if (cancelled) return
        val kind = kinds[i]
        var settled = false
        val ready = { info: Info ->
            if (!settled && !cancelled) {
                settled = true
                Log.i(TAG, "$kind is up")
                onReady(info)
            }
        }
        val fail = { why: Int, log: String ->
            if (!settled && !cancelled) {
                settled = true
                Log.i(TAG, "$kind failed: $log")
                cleanUp()
                cleanUp = {}
                if (i + 1 < kinds.size) attempt(i + 1, onReady, onFail, onStopped) else onFail(why)
            }
        }
        val stopped = { if (settled && !cancelled) onStopped() }
        if (kind != WifiKind.STANDARD) main.postDelayed({ fail(R.string.err_generic, "no answer") }, 12_000)
        try {
            if (kind == WifiKind.DIRECT_5) direct(ready, fail, stopped) else local(kind == WifiKind.HOTSPOT_5, ready, fail, stopped)
        } catch (e: SecurityException) {
            fail(R.string.err_permission, "$e")
        } catch (e: IllegalStateException) {
            fail(R.string.err_busy, "$e")
        } catch (e: RuntimeException) {
            fail(R.string.err_generic, "$e")
        }
    }

    /** Whether a device has joined, for the kinds of Wi-Fi where Android tells us. */
    @Volatile var hasGuest = false
        private set

    fun stop() {
        cancelled = true
        NetUtil.closedOwnMs = System.currentTimeMillis()
        cleanUp()
        cleanUp = {}
    }

    // ------------------------------------------------------------ Android's local-only hotspot

    @SuppressLint("MissingPermission")
    private fun local(fast: Boolean, ready: (Info) -> Unit, fail: (Int, String) -> Unit, stopped: () -> Unit) {
        var over = false
        var reservation: WifiManager.LocalOnlyHotspotReservation? = null
        cleanUp = {
            over = true
            try { reservation?.close() } catch (_: Exception) {}
        }
        val cb = object : WifiManager.LocalOnlyHotspotCallback() {
            override fun onStarted(r: WifiManager.LocalOnlyHotspotReservation) {
                if (over) { r.close(); return }
                reservation = r
                ready(info(r, fast))
            }

            override fun onStopped() = stopped()

            override fun onFailed(reason: Int) = fail(
                when (reason) {
                    ERROR_INCOMPATIBLE_MODE -> R.string.err_hotspot_on
                    ERROR_TETHERING_DISALLOWED -> R.string.err_not_allowed
                    else -> R.string.err_generic
                }, "reason $reason",
            )
        }
        if (fast && Build.VERSION.SDK_INT >= 36) {
            val anyChannel = SparseIntArray().apply { put(SoftApConfiguration.BAND_5GHZ, 0) }
            wifi.startLocalOnlyHotspotWithConfiguration(SoftApConfiguration.Builder().setChannels(anyChannel).build(), app.mainExecutor, cb)
        } else wifi.startLocalOnlyHotspot(cb, main)
    }

    private fun info(r: WifiManager.LocalOnlyHotspotReservation, fast: Boolean): Info {
        if (Build.VERSION.SDK_INT >= 30) {
            val c = r.softApConfiguration
            val ssid = if (Build.VERSION.SDK_INT >= 33) {
                c.wifiSsid?.toString()?.removeSurrounding("\"")
            } else {
                @Suppress("DEPRECATION") c.ssid
            }
            return Info(ssid ?: "", c.passphrase ?: "", c.securityType == SoftApConfiguration.SECURITY_TYPE_OPEN, fast)
        }
        @Suppress("DEPRECATION") val c = r.wifiConfiguration
        @Suppress("DEPRECATION")
        return Info(c?.SSID?.removeSurrounding("\"") ?: "", c?.preSharedKey?.removeSurrounding("\"") ?: "", c?.preSharedKey.isNullOrEmpty(), fast)
    }

    // ------------------------------------------------------------ 5 GHz Wi-Fi Direct network

    @SuppressLint("MissingPermission")
    private fun direct(ready: (Info) -> Unit, fail: (Int, String) -> Unit, stopped: () -> Unit) {
        val p2p = app.getSystemService(WifiP2pManager::class.java)
        val channel = p2p?.initialize(app, Looper.getMainLooper(), null)
        if (channel == null) { fail(R.string.err_generic, "no Wi-Fi Direct"); return }
        var over = false
        var created = false
        var up = false
        // Tells us when the network goes away, for example because Wi-Fi was turned off.
        val watcher = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                if (up && !over) p2p.requestGroupInfo(channel) { g -> if (g == null && !over) stopped() else if (g != null) hasGuest = g.clientList.isNotEmpty() }
            }
        }
        val filter = IntentFilter(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION)
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(watcher, filter, Context.RECEIVER_NOT_EXPORTED) else app.registerReceiver(watcher, filter)
        cleanUp = {
            over = true
            app.unregisterReceiver(watcher)
            if (created) p2p.removeGroup(channel, object : WifiP2pManager.ActionListener {
                override fun onSuccess() = channel.close()
                override fun onFailure(reason: Int) = channel.close()
            }) else channel.close()
        }

        val random = SecureRandom()
        val name = WifiPlan.directName(random)
        val password = WifiPlan.password(random)
        fun waitUntilUp() {
            if (over) return
            p2p.requestGroupInfo(channel) { g ->
                p2p.requestConnectionInfo(channel) { c ->
                    val ip = c?.groupOwnerAddress?.hostAddress
                    if (over) return@requestConnectionInfo
                    if (g != null && g.isGroupOwner && ip != null) {
                        up = true
                        ready(Info(g.networkName ?: name, g.passphrase ?: password, false, g.frequency !in 1..4900, ip))
                    } else main.postDelayed(::waitUntilUp, 300)
                }
            }
        }
        fun create() {
            if (over) return
            val config = WifiP2pConfig.Builder().setNetworkName(name).setPassphrase(password)
                .setGroupOperatingBand(WifiP2pConfig.GROUP_OWNER_BAND_5GHZ).build()
            created = true
            p2p.createGroup(channel, config, object : WifiP2pManager.ActionListener {
                override fun onSuccess() = waitUntilUp()
                override fun onFailure(reason: Int) { created = false; fail(R.string.err_generic, "Wi-Fi Direct error $reason") }
            })
        }
        p2p.requestGroupInfo(channel) { g ->
            when {
                over -> {}
                g == null -> create()
                // Left over from Sende being closed suddenly.
                g.isGroupOwner && g.networkName?.endsWith(WifiPlan.DIRECT_SUFFIX) == true ->
                    p2p.removeGroup(channel, object : WifiP2pManager.ActionListener {
                        override fun onSuccess() { main.postDelayed(::create, 600) }
                        override fun onFailure(reason: Int) = fail(R.string.err_generic, "Wi-Fi Direct is busy")
                    })
                // In use by something else, such as screen casting: leave it alone.
                else -> fail(R.string.err_generic, "Wi-Fi Direct is in use")
            }
        }
    }

    companion object {
        private const val TAG = "Hotspot"

        fun kinds(ctx: Context, wantFast: Boolean): List<WifiKind> = WifiPlan.kinds(
            Build.VERSION.SDK_INT, canBeFast(ctx), ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_WIFI_DIRECT), wantFast,
        )

        fun canBeFast(ctx: Context): Boolean = ctx.applicationContext.getSystemService(WifiManager::class.java)?.is5GHzBandSupported == true
    }
}

object NetUtil {
    private val CELLULAR = listOf("rmnet", "ccmni", "pdp", "rev_rmnet", "v4-", "clat", "tun", "ipsec", "dummy", "lo", "ip6tnl", "sit", "seth", "usb")

    fun locationOn(ctx: Context): Boolean = try {
        ctx.getSystemService(LocationManager::class.java).isLocationEnabled
    } catch (e: Exception) { true }

    /** IPv4 address of this phone on the Wi-Fi network it has joined. */
    @Suppress("DEPRECATION")
    fun wifiClientAddress(ctx: Context): String? {
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return null
        for (n in cm.allNetworks) {
            val caps = cm.getNetworkCapabilities(n) ?: continue
            if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) continue
            val lp = cm.getLinkProperties(n) ?: continue
            lp.linkAddresses.map { it.address }.firstOrNull { it is Inet4Address && !it.isLoopbackAddress }?.let { return it.hostAddress }
        }
        return null
    }

    /** When Sende last closed its own Wi-Fi. Its address lingers for a moment and isn't the person's hotspot. */
    @Volatile var closedOwnMs = 0L

    /**
     * This phone's address on a hotspot the person turned on themselves, or null. Sende must use that one
     * and never start its own: Android would close the hotspot, and with it everyone's internet.
     */
    fun personalHotspot(ctx: Context): String? {
        if (System.currentTimeMillis() - closedOwnMs < 4000) return null
        val joined = wifiClientAddress(ctx)
        val ifaces = try { NetworkInterface.getNetworkInterfaces()?.toList().orEmpty() } catch (e: Exception) { return null }
        for (ni in ifaces.sortedBy { if (it.name.startsWith("wlan")) 1 else 0 }) {
            // ap0, swlan0, softap0 or wlan1; wlan0 when the phone isn't on a Wi-Fi itself. Wi-Fi Direct (p2p) is something else.
            if (!Regex("^(ap|swlan|softap|wlan|ap_br_).*").matches(ni.name.lowercase())) continue
            try { if (!ni.isUp) continue } catch (e: Exception) { continue }
            ni.inetAddresses.toList().firstOrNull { it is Inet4Address && it.isSiteLocalAddress && it.hostAddress != joined }?.let { return it.hostAddress }
        }
        return null
    }

    /**
     * Best guess at the address other phones reach us on through a hotspot this phone is running.
     * Skips mobile-data interfaces and (optionally) the address this phone has on a normal Wi-Fi network.
     */
    fun hotspotAddress(excludeIp: String?): String? {
        data class Cand(val ip: String, val rank: Int)
        val cands = mutableListOf<Cand>()
        val ifaces = try { NetworkInterface.getNetworkInterfaces()?.toList() ?: emptyList() } catch (e: Exception) { emptyList() }
        for (ni in ifaces) {
            val name = ni.name.lowercase()
            try { if (!ni.isUp || ni.isLoopback) continue } catch (e: Exception) { continue }
            if (CELLULAR.any { name.startsWith(it) }) continue
            for (a in ni.inetAddresses.toList()) {
                if (a !is Inet4Address || a.isLoopbackAddress || !a.isSiteLocalAddress) continue
                if (a.hostAddress == excludeIp) continue
                var rank = when {
                    name.contains("ap") || name.startsWith("swlan") || name.contains("softap") -> 0
                    name.startsWith("wlan") -> 1
                    else -> 2
                }
                if (a.hostAddress?.startsWith("192.168.") != true) rank += 1 // hotspots almost always use 192.168.x.x
                cands.add(Cand(a.hostAddress ?: continue, rank))
            }
        }
        return cands.minByOrNull { it.rank }?.ip
    }

    /** Escapes text for a WIFI: QR code. */
    fun wifiQr(ssid: String, password: String, open: Boolean): String {
        fun esc(s: String) = s.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace(":", "\\:").replace("\"", "\\\"")
        return if (open) "WIFI:T:nopass;S:${esc(ssid)};;" else "WIFI:T:WPA;S:${esc(ssid)};P:${esc(password)};;"
    }
}

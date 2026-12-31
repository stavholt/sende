package com.stavholt.sende

import android.annotation.SuppressLint
import android.app.Activity
import android.app.PendingIntent
import android.app.usage.NetworkStats
import android.app.usage.NetworkStatsManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Canvas
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.Telephony
import android.telecom.TelecomManager
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** What the laptop may see and do on the user's own phone. */
@SuppressLint("MissingPermission") // granted by Sende on the laptop; without it the call fails and says so
class PhoneTools(private val ctx: Context) {
    private val cr = ctx.contentResolver
    private val names = HashMap<String, String?>()

    fun nameOf(number: String): String? = synchronized(names) {
        names.getOrPut(number) {
            try {
                cr.query(Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number)), arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
            } catch (e: Exception) { null }
        }
    }

    // ------------------------------------------------------------ battery, signal and data

    fun status(month: Long, day: Long): JSONObject {
        val b = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val tm = ctx.getSystemService(TelephonyManager::class.java)
        val now = System.currentTimeMillis()
        return json("status",
            "battery" to b?.let { it.getIntExtra(BatteryManager.EXTRA_LEVEL, 0) * 100 / maxOf(1, it.getIntExtra(BatteryManager.EXTRA_SCALE, 100)) },
            "charging" to ((b?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) > 0),
            "heat" to b?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0)?.div(10.0),
            "carrier" to tm.networkOperatorName,
            "net" to try { kind(tm.dataNetworkType) } catch (e: SecurityException) { "" },
            "bars" to tm.signalStrength?.level,
            "month" to used(month, now, false), "day" to used(day, now, false),
            "monthLaptop" to used(month, now, true), "dayLaptop" to used(day, now, true))
    }

    private fun kind(t: Int) = when (t) {
        TelephonyManager.NETWORK_TYPE_NR -> "5G"
        TelephonyManager.NETWORK_TYPE_LTE -> "4G"
        TelephonyManager.NETWORK_TYPE_UNKNOWN -> ""
        TelephonyManager.NETWORK_TYPE_GPRS, TelephonyManager.NETWORK_TYPE_EDGE, TelephonyManager.NETWORK_TYPE_GSM -> "2G"
        else -> "3G"
    }

    /** Mobile data in bytes: all of it, or only what went through the hotspot. Null without permission. */
    @Suppress("DEPRECATION")
    private fun used(from: Long, to: Long, hotspot: Boolean): Long? = try {
        val m = ctx.getSystemService(NetworkStatsManager::class.java)
        if (!hotspot) m.querySummaryForDevice(ConnectivityManager.TYPE_MOBILE, null, from, to).run { rxBytes + txBytes }
        else m.queryDetailsForUid(ConnectivityManager.TYPE_MOBILE, null, from, to, NetworkStats.Bucket.UID_TETHERING).use { s ->
            var sum = 0L
            val b = NetworkStats.Bucket()
            while (s.hasNextBucket()) { s.getNextBucket(b); sum += b.rxBytes + b.txBytes }
            sum
        }
    } catch (e: Exception) { null }

    // ------------------------------------------------------------ messages, contacts, calls

    fun threads(): JSONArray {
        val seen = LinkedHashMap<Long, JSONObject>()
        cr.query(Telephony.Sms.CONTENT_URI, arrayOf("thread_id", "address", "body", "date", "type", "read"), null, null, "date DESC LIMIT 3000")?.use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val unread = c.getInt(4) == 1 && c.getInt(5) == 0
                val t = seen[id]
                if (t != null) { if (unread) t.put("unread", t.getInt("unread") + 1); continue }
                if (seen.size >= 200) continue
                val number = c.getString(1) ?: ""
                seen[id] = JSONObject().put("thread", id).put("number", number).put("name", nameOf(number) ?: "").put("text", (c.getString(2) ?: "").take(160)).put("at", c.getLong(3)).put("mine", c.getInt(4) != 1).put("unread", if (unread) 1 else 0)
            }
        }
        return JSONArray(seen.values)
    }

    fun thread(id: Long) = JSONArray().also { list ->
        cr.query(Telephony.Sms.CONTENT_URI, arrayOf("_id", "body", "date", "type"), "thread_id=?", arrayOf("$id"), "date DESC LIMIT 200")?.use { c ->
            while (c.moveToNext()) list.put(JSONObject().put("id", c.getLong(0)).put("text", c.getString(1) ?: "").put("at", c.getLong(2)).put("mine", c.getInt(3) != 1).put("failed", c.getInt(3) == 5))
        }
    }

    fun sendText(number: String, text: String) {
        // With two SIMs and "ask every time", Android has no default, so the one in the first slot is used.
        val chosen = SubscriptionManager.getDefaultSmsSubscriptionId()
        val sim = if (SubscriptionManager.isValidSubscriptionId(chosen)) chosen
            else ctx.getSystemService(SubscriptionManager::class.java).activeSubscriptionInfoList?.minByOrNull { it.simSlotIndex }?.subscriptionId ?: throw IllegalStateException("There is no SIM that can send a message.")
        @Suppress("DEPRECATION")
        val m = if (android.os.Build.VERSION.SDK_INT >= 31) ctx.getSystemService(SmsManager::class.java).createForSubscriptionId(sim) else SmsManager.getSmsManagerForSubscriptionId(sim)
        val parts = m.divideMessage(text)
        val action = "com.stavholt.sende.SENT." + System.nanoTime()
        val left = CountDownLatch(parts.size)
        val result = AtomicInteger(Activity.RESULT_OK)
        val told = object : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) { if (resultCode != Activity.RESULT_OK) result.set(resultCode); left.countDown() } }
        if (android.os.Build.VERSION.SDK_INT >= 33) ctx.registerReceiver(told, IntentFilter(action), Context.RECEIVER_NOT_EXPORTED) else @Suppress("UnspecifiedRegisterReceiverFlag") ctx.registerReceiver(told, IntentFilter(action))
        try {
            val sent = PendingIntent.getBroadcast(ctx, 0, Intent(action).setPackage(ctx.packageName), PendingIntent.FLAG_IMMUTABLE)
            m.sendMultipartTextMessage(number, null, parts, ArrayList(parts.map { sent }), null)
            // Slow networks may take longer; then the phone keeps trying and nothing is claimed.
            left.await(10, TimeUnit.SECONDS)
        } finally { ctx.unregisterReceiver(told) }
        when (result.get()) {
            Activity.RESULT_OK -> {}
            SmsManager.RESULT_ERROR_NO_SERVICE, SmsManager.RESULT_ERROR_RADIO_OFF -> throw IllegalStateException("Not sent: the phone has no signal.")
            else -> throw IllegalStateException("The phone couldn't send it. Check the balance and the number.")
        }
    }

    fun contacts() = JSONArray().also { list ->
        cr.query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI, arrayOf("display_name", "data1"), null, null, "display_name COLLATE NOCASE")?.use { c ->
            val seen = HashSet<String>()
            while (c.moveToNext() && list.length() < 5000) {
                val name = c.getString(0) ?: continue
                val number = c.getString(1) ?: continue
                if (seen.add(name + number.filter { it.isDigit() }.takeLast(9))) list.put(JSONObject().put("name", name).put("number", number))
            }
        }
    }

    fun callLog() = JSONArray().also { list ->
        cr.query(CallLog.Calls.CONTENT_URI, arrayOf("number", "name", "date", "type", "duration"), null, null, "date DESC")?.use { c ->
            while (c.moveToNext() && list.length() < 100) list.put(JSONObject().put("number", c.getString(0) ?: "").put("name", c.getString(1) ?: "").put("at", c.getLong(2)).put("type", c.getInt(3)).put("seconds", c.getLong(4)))
        }
    }

    private val telecom get() = ctx.getSystemService(TelecomManager::class.java)
    fun dial(number: String) = telecom.placeCall(Uri.fromParts("tel", number, null), null)
    @Suppress("DEPRECATION") fun answer() = telecom.acceptRingingCall()
    @Suppress("DEPRECATION") fun hangUp() { if (!telecom.endCall()) throw IllegalStateException("There is no call to end.") }

    // ------------------------------------------------------------ apps

    fun labelOf(pkg: String): String = try { ctx.packageManager.run { getApplicationLabel(getApplicationInfo(pkg, 0)).toString() } } catch (e: Exception) { pkg }

    fun apps(): JSONArray {
        val pm = ctx.packageManager
        val list = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0).distinctBy { it.activityInfo.packageName }
        return JSONArray(list.filter { it.activityInfo.packageName != ctx.packageName }.map { JSONObject().put("pkg", it.activityInfo.packageName).put("name", it.loadLabel(pm).toString()).put("icon", picture(it.loadIcon(pm))) }.sortedBy { it.getString("name").lowercase() })
    }

    private fun picture(d: android.graphics.drawable.Drawable): String {
        val b = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888)
        d.setBounds(0, 0, 96, 96)
        d.draw(Canvas(b))
        return ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray().let { Base64.encodeToString(it, Base64.NO_WRAP) }
    }

    // ------------------------------------------------------------ find my phone

    private var player: MediaPlayer? = null
    private var before = -1
    private val main = Handler(Looper.getMainLooper())
    private val enough = Runnable { ring(false) }

    /** As loud as an alarm, also on silent, for a minute at most. */
    fun ring(on: Boolean) {
        val audio = ctx.getSystemService(AudioManager::class.java)
        val shake = ctx.getSystemService(Vibrator::class.java)
        main.removeCallbacks(enough)
        player?.run { try { stop() } catch (_: IllegalStateException) {}; release() }
        player = null
        shake?.cancel()
        if (before >= 0) { audio.setStreamVolume(AudioManager.STREAM_ALARM, before, 0); before = -1 }
        if (!on) return
        before = audio.getStreamVolume(AudioManager.STREAM_ALARM)
        audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
        val sound = RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getActualDefaultRingtoneUri(ctx, RingtoneManager.TYPE_RINGTONE)
        shake?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 700, 400), 0))
        main.postDelayed(enough, 60_000)
        if (sound != null) player = MediaPlayer().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
            setDataSource(ctx, sound)
            isLooping = true
            prepare()
            start()
        }
    }
}

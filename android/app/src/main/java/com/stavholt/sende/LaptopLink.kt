package com.stavholt.sende

import android.app.Notification
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.ContentObserver
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Telephony
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.telephony.TelephonyManager
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** A way to the laptop: through the debugging connection, or directly over the encrypted link. */
class Wire(val input: java.io.InputStream, val output: java.io.OutputStream, private val end: () -> Unit) { fun close() = end() }

/** Talks to Sende on the laptop, one JSON message per line. */
object Laptop {
    @Volatile private var socket: Wire? = null
    /** The laptop says so when the connection is encrypted. Until then nothing about the user is sent. */
    @Volatile private var started = false
    val connected get() = socket != null && started

    // One after another on a thread of its own: a laptop that fell asleep must never hold up the phone.
    private val line = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, LinkedBlockingQueue()) { r -> Thread(r, "sende-laptop-out").apply { isDaemon = true } }

    fun send(j: JSONObject) {
        val s = socket ?: return
        if (!started && !j.has("id") && j.optString("t") != "hello") return
        // Nobody is listening any more. The laptop gets everything again when it's back.
        if (line.queue.size > 2000) { line.queue.clear(); return drop(s) }
        line.execute { if (socket === s) try { s.output.write((j.toString() + "\n").toByteArray()); s.output.flush() } catch (_: IOException) { drop(s) } }
    }

    internal fun take(s: Wire) { val old = socket; started = false; socket = s; try { old?.close() } catch (_: IOException) {} }
    internal fun start(s: Wire) { if (socket === s) started = true }
    /** Ends it from the phone's side. */
    fun end() { socket?.let(::drop) }
    internal fun drop(s: Wire) { if (socket === s) { socket = null; started = false }; try { s.close() } catch (_: IOException) {} }
}

fun json(t: String, vararg p: Pair<String, Any?>) = JSONObject().put("t", t).apply { for ((k, v) in p) put(k, v ?: JSONObject.NULL) }

/** Lives as long as Android allows notification access: passes on notifications and calls, and does what the laptop asks. */
class LaptopLink : NotificationListenerService() {
    private var server: LocalServerSocket? = null
    @Volatile private var gone = false
    @Volatile private var mine: Wire? = null
    private val main = Handler(Looper.getMainLooper())
    private val phone by lazy { PhoneTools(this) }

    private val calls = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            // Android sends this twice; the one with the number is the useful one.
            @Suppress("DEPRECATION") val number = i.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)
            val state = i.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
            Laptop.send(json("call", "state" to state.lowercase(), "number" to number, "name" to number?.let(phone::nameOf)))
        }
    }

    private val battery = object : BroadcastReceiver() {
        private var last = ""
        override fun onReceive(c: Context, i: Intent) {
            val now = "${i.getIntExtra("level", 0)}|${i.getIntExtra("plugged", 0) > 0}"
            if (now != last) { last = now; Laptop.send(json("changed", "what" to "status")) }
        }
    }

    private val texts = object : ContentObserver(main) { override fun onChange(self: Boolean) { Laptop.send(json("changed", "what" to "sms")) } }

    override fun onCreate() {
        super.onCreate()
        current = this
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            registerReceiver(calls, IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED), RECEIVER_EXPORTED)
            registerReceiver(battery, IntentFilter(Intent.ACTION_BATTERY_CHANGED), RECEIVER_EXPORTED)
        } else {
            registerReceiver(calls, IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED))
            registerReceiver(battery, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        }
        try { contentResolver.registerContentObserver(Telephony.Sms.CONTENT_URI, true, texts) } catch (_: SecurityException) {}
        Thread(::listen, "sende-laptop").apply { isDaemon = true }.start()
        Thread { SecureLink.start(this) }.start()
    }

    override fun onDestroy() {
        gone = true
        try { server?.close() } catch (_: IOException) {}
        mine?.let(Laptop::drop)
        // Android may have started the next one already. Then the link is that one's.
        if (current === this) { current = null; SecureLink.stop() }
        for (r in listOf(calls, battery)) try { unregisterReceiver(r) } catch (_: IllegalArgumentException) {}
        contentResolver.unregisterContentObserver(texts)
        phone.ring(false)
        super.onDestroy()
    }

    private fun listen() {
        // The one before this may still be closing.
        var s: LocalServerSocket? = null
        while (s == null && !gone) s = try { LocalServerSocket("sende") } catch (e: IOException) { Thread.sleep(300); null }
        if (s == null) return
        server = s
        if (gone) { try { s.close() } catch (_: IOException) {}; return }
        while (true) {
            val c = try { s.accept() } catch (e: IOException) { return }
            // Only the debugging connection (shell) may talk to us, never another app on this phone.
            val uid = try { c.peerCredentials.uid } catch (e: IOException) { -1 }
            if (uid != 2000 && uid != 0) { try { c.close() } catch (_: IOException) {}; continue }
            val w = Wire(c.inputStream, c.outputStream) { c.close() }
            Thread({ accept(w) }, "sende-laptop-in").apply { isDaemon = true }.start()
        }
    }

    /** Also called by SecureLink, which has made sure that it's the paired laptop. Returns when the laptop is gone. */
    fun accept(w: Wire) { mine = w; Laptop.take(w); serve(w) }

    private fun serve(c: Wire) {
        var on = false
        try {
            val input = BufferedReader(InputStreamReader(c.input), 1 shl 16)
            SecureLink.start(this)
            Laptop.send(json("hello", "name" to Store.deviceName(this), "version" to BuildConfig.VERSION_NAME, "paired" to (Guard.laptop(this) != null), "stopped" to Guard.stopped(this)))
            while (true) {
                val line = input.readLine() ?: break
                val j = try { JSONObject(line) } catch (e: org.json.JSONException) { continue }
                if (j.optString("t") == "start" && !Guard.stopped(this)) {
                    if (!on) { on = true; Guard.back(); Guard.log(this, "Laptop connected") }
                    Laptop.start(c)
                    try { activeNotifications?.sortedBy { it.postTime }?.forEach { tell(it, old = true) } } catch (_: Exception) {}
                }
                // The answer comes when the user has touched the sensor. Everything else goes on meanwhile.
                if (j.optString("t") == "approve") { approve(j); continue }
                val answer = try { handle(j) } catch (e: NeedsFinger) { json("error", "text" to "approve", "group" to e.group) } catch (e: Exception) { Log.i("Sende", "laptop asked ${j.optString("t")}", e); json("error", "text" to (e.message ?: e.javaClass.simpleName)) }
                if (j.has("id")) Laptop.send((answer ?: json("ok")).put("id", j.get("id")))
            }
        } catch (_: IOException) {} finally { Laptop.drop(c); if (on) { Guard.left(); Guard.log(this, "Laptop disconnected") } }
    }

    companion object { @Volatile var current: LaptopLink? = null; private set }
    private class NeedsFinger(val group: String) : Exception()
    private fun need(group: String) { if (!Guard.may(this, group)) throw NeedsFinger(group) }

    private fun approve(j: JSONObject) {
        val id = j.get("id")
        val group = j.getString("group")
        if (Guard.stopped(this) || !Laptop.connected) return Laptop.send(json("error", "text" to "stopped").put("id", id))
        val what = when (group) {
            "unlock" -> "Unlock Sende on the laptop?" to "This opens your messages and files there"
            in Guard.GROUPS -> "Allow your laptop “${Guard.laptopName(this)}”?" to "To use your ${Guard.GROUPS[group]}"
            else -> return Laptop.send(json("error", "text" to "unknown").put("id", id))
        }
        Approval.ask(this, what.first, what.second) { yes ->
            if (yes && group in Guard.GROUPS) Guard.give(group)
            Guard.log(this, (if (yes) "Allowed: " else "Not allowed: ") + (Guard.GROUPS[group] ?: "unlock the laptop’s Sende"))
            Laptop.send(json("approved", "yes" to yes).put("id", id))
        }
    }

    private fun handle(j: JSONObject): JSONObject? {
        // Before "start", the only thing to talk about is who this laptop is.
        if (j.getString("t") == "trust") {
            val why = Guard.trust(this, android.util.Base64.decode(j.getString("cert"), android.util.Base64.NO_WRAP), j.optString("name", "your laptop"))
            if (why != null) return json("error", "text" to why)
            SecureLink.start(this)
            return json("trusted", "cert" to SecureLink.text(SecureLink.certificate()), "port" to SecureLink.PORT)
        }
        if (!Laptop.connected) return json("error", "text" to if (Guard.stopped(this)) "stopped" else "not started")
        when (j.getString("t")) {
            "start" -> return json("guard").put("guard", Guard.state(this))
            "revoke" -> Guard.forget()
            "used" -> Guard.log(this, j.getString("what").take(80))
            "threads", "thread", "send", "contacts", "calls", "dial" -> need("messages")
        }
        when (j.getString("t")) {
            "start", "revoke", "used" -> {}
            "status" -> return phone.status(j.optLong("month"), j.optLong("day"))
            "reply" -> reply(j.getString("key"), j.getString("text"))
            "press" -> find(j.getString("key")).notification.actions[j.getInt("n")].actionIntent.send()
            "dismiss" -> cancelNotification(j.getString("key"))
            "threads" -> return json("threads", "list" to phone.threads())
            "thread" -> return json("thread", "list" to phone.thread(j.getLong("thread")))
            "send" -> phone.sendText(j.getString("number"), j.getString("text"))
            "contacts" -> return json("contacts", "list" to phone.contacts())
            "calls" -> return json("calls", "list" to phone.callLog())
            "dial" -> phone.dial(j.getString("number"))
            "answer" -> phone.answer()
            "hangup" -> phone.hangUp()
            "apps" -> return json("apps", "list" to phone.apps())
            "ring" -> main.post { phone.ring(j.getBoolean("on")) }
            "quiet" -> requestInterruptionFilter(if (j.getBoolean("on")) INTERRUPTION_FILTER_PRIORITY else INTERRUPTION_FILTER_ALL)
            "scan" -> startActivity(Intent(this, ScanActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            "guard" -> return json("guard").put("guard", Guard.state(this))
            // For the page "My laptop", and reminders
            "row" -> Desk.row(j)
            "heard" -> Desk.heard(j)
            "starts" -> Desk.starts(j.getJSONArray("list"))
            "padProblem" -> Desk.pad(j.getString("text"))
            "remind" -> Reminders.set(this, j.getString("reminder"), j.getLong("at"), j.getString("what"))
            "unremind" -> Reminders.cancel(this, j.getString("reminder"))
            else -> return json("error", "text" to "unknown")
        }
        return null
    }

    // ------------------------------------------------------------ notifications

    /** The laptop may be quicker than Android, which only now hands over what's there. */
    override fun onListenerConnected() { Thread { try { activeNotifications?.sortedBy { it.postTime }?.forEach { tell(it, old = true) } } catch (_: Exception) {} }.start() }
    override fun onNotificationPosted(sbn: StatusBarNotification) = tell(sbn, old = false)
    override fun onNotificationRemoved(sbn: StatusBarNotification) { Laptop.send(json("gone", "key" to sbn.key)) }

    private fun tell(s: StatusBarNotification, old: Boolean) {
        val n = s.notification
        val call = n.category == Notification.CATEGORY_CALL
        // Music players, downloads and "running in the background" would only be noise.
        if (s.packageName == packageName || (s.isOngoing && !call) || n.flags and Notification.FLAG_GROUP_SUMMARY != 0 || n.category == Notification.CATEGORY_TRANSPORT) return
        val x = n.extras
        val messages = x.getParcelableArray(Notification.EXTRA_MESSAGES)
        val last = (messages?.lastOrNull() as? Bundle)
        val title = (x.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) ?: x.getCharSequence(Notification.EXTRA_TITLE) ?: "").toString()
        val text = (last?.getCharSequence("text") ?: x.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: x.getCharSequence(Notification.EXTRA_TEXT) ?: "").toString()
        if (title.isBlank() && text.isBlank()) return
        val actions = JSONArray()
        n.actions?.forEachIndexed { i, a -> if (a.remoteInputs.isNullOrEmpty() && !a.title.isNullOrBlank()) actions.put(JSONObject().put("n", i).put("title", a.title.toString())) }
        Laptop.send(json("notification", "key" to s.key, "pkg" to s.packageName, "app" to phone.labelOf(s.packageName), "title" to title.take(200), "text" to text.take(2000),
            "at" to s.postTime, "call" to call, "reply" to (replyAction(n) != null), "actions" to actions, "old" to old, "group" to x.getCharSequence(Notification.EXTRA_TITLE)?.toString()))
    }

    private fun find(key: String) = activeNotifications.firstOrNull { it.key == key } ?: throw IllegalStateException("That notification is gone.")

    private fun replyAction(n: Notification) = n.actions?.firstOrNull { a -> a.remoteInputs?.any { it.allowFreeFormInput } == true }

    private fun reply(key: String, text: String) {
        val a = replyAction(find(key).notification) ?: throw IllegalStateException("This one can't be answered from here.")
        val results = Bundle()
        for (r in a.remoteInputs) results.putCharSequence(r.resultKey, text)
        val i = Intent()
        RemoteInput.addResultsToIntent(a.remoteInputs, i, results)
        a.actionIntent.send(this, 0, i)
    }
}

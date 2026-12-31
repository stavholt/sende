package com.stavholt.sende

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import org.json.JSONArray
import org.json.JSONObject

/** Reminders that were said on the laptop or here. They ring on the phone, also when the laptop is off. */
object Reminders {
    private const val CHANNEL = "reminders"
    private fun prefs(c: Context) = c.getSharedPreferences("reminders", Context.MODE_PRIVATE)
    @Synchronized private fun all(c: Context): MutableList<JSONObject> = try { JSONArray(prefs(c).getString("all", "[]")).let { a -> (0 until a.length()).map(a::getJSONObject).toMutableList() } } catch (e: org.json.JSONException) { mutableListOf() }
    @Synchronized private fun save(c: Context, l: List<JSONObject>) = prefs(c).edit().putString("all", JSONArray(l).toString()).commit()

    private fun alarm(c: Context, id: String) = PendingIntent.getBroadcast(c, id.hashCode(), Intent(c, ReminderReceiver::class.java).setAction("ring").putExtra("id", id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    private fun plan(c: Context, j: JSONObject) {
        val open = PendingIntent.getActivity(c, 0, Intent(c, LaptopActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val m = c.getSystemService(AlarmManager::class.java)
        // An exact alarm, which also works while the phone sleeps. If the maker forbids that, a little later is better than never.
        try { m.setAlarmClock(AlarmManager.AlarmClockInfo(j.getLong("at"), open), alarm(c, j.getString("id"))) } catch (e: SecurityException) { m.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, j.getLong("at"), alarm(c, j.getString("id"))) }
    }

    fun set(c: Context, id: String, at: Long, what: String) {
        val j = JSONObject().put("id", id).put("at", at).put("what", what.take(200))
        save(c, all(c).filter { it.getString("id") != id && it.getLong("at") > System.currentTimeMillis() - 86_400_000L }.takeLast(199) + j)
        plan(c, j)
    }
    fun cancel(c: Context, id: String) { c.getSystemService(AlarmManager::class.java).cancel(alarm(c, id)); save(c, all(c).filter { it.getString("id") != id }); c.getSystemService(NotificationManager::class.java).cancel(id.hashCode()) }
    /** After a restart Android has forgotten the alarms. What was missed meanwhile rings now. */
    fun restore(c: Context) { for (j in all(c)) if (j.getLong("at") > System.currentTimeMillis()) plan(c, j) else ring(c, j.getString("id")) }

    fun ring(c: Context, id: String) {
        val l = all(c); val j = l.firstOrNull { it.getString("id") == id } ?: return
        save(c, l - j)
        val m = c.getSystemService(NotificationManager::class.java)
        val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        m.createNotificationChannel(NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_HIGH).apply { setSound(sound, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()); enableVibration(true) })
        val what = j.getString("what")
        val later = PendingIntent.getBroadcast(c, id.hashCode() + 1, Intent(c, ReminderReceiver::class.java).setAction("later").putExtra("id", id).putExtra("what", what), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        m.notify(id.hashCode(), Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_stat).setContentTitle(what).setContentText("Reminder").setCategory(Notification.CATEGORY_REMINDER).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(c, 0, Intent(c, LaptopActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).addAction(Notification.Action.Builder(null, "In 10 minutes", later).build()).build())
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val id = i.getStringExtra("id")
        when (i.action) {
            "ring" -> id?.let { Reminders.ring(c, it) }
            "later" -> if (id != null) { c.getSystemService(NotificationManager::class.java).cancel(id.hashCode()); Reminders.set(c, id, System.currentTimeMillis() + 600_000, i.getStringExtra("what") ?: "Reminder") }
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> Reminders.restore(c)
        }
    }
}

package com.stavholt.sende

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.IBinder
import android.os.PowerManager
import com.stavholt.sende.core.Offer

/** Keeps transfers running with the screen off or the app in the background. */
class TransferService : Service() {
    private var wake: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            Session.end(this)
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_ACCEPT || intent?.action == ACTION_DECLINE) {
            val yes = intent.action == ACTION_ACCEPT
            intent.getStringExtra(EXTRA_OFFER)?.let { id -> Session.server?.offers?.answer(id, yes) }
            getSystemService(NotificationManager::class.java).cancel(2)
        }
        if (!Session.active) {
            stopSelf()
            return START_NOT_STICKY
        }
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, SessionActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, TransferService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = getString(when (Session.mode) {
            Session.Mode.SEND, Session.Mode.DIRECT -> R.string.notif_send
            Session.Mode.BOTH, Session.Mode.ROOM -> R.string.notif_computer
            else -> R.string.notif_receive
        })
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, getString(R.string.stop), stop).build())
            .build()
        startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)

        if (wake == null) {
            wake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Sende:transfer")
                .apply { setReferenceCounted(false); acquire(6 * 60 * 60 * 1000L) }
        }
        if (wifiLock == null) {
            @Suppress("DEPRECATION")
            wifiLock = getSystemService(WifiManager::class.java)
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Sende:wifi")
                .apply { setReferenceCounted(false); acquire() }
        }
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // App swiped away from Recents: stop sharing.
        Session.end(this)
        stopSelf()
    }

    override fun onDestroy() {
        try { wake?.release() } catch (_: Exception) {}
        try { wifiLock?.release() } catch (_: Exception) {}
        wake = null
        wifiLock = null
        getSystemService(NotificationManager::class.java).cancel(2)
        super.onDestroy()
    }

    companion object {
        const val CHANNEL = "transfer"
        const val ACTION_STOP = "com.stavholt.sende.STOP"
        private const val ACTION_ACCEPT = "com.stavholt.sende.ACCEPT"
        private const val ACTION_DECLINE = "com.stavholt.sende.DECLINE"
        private const val EXTRA_OFFER = "offer"
        private const val ASK_CHANNEL = "ask"

        /** "Ali wants to send 3 files", when Sende isn't on screen. */
        fun ask(ctx: Context, o: Offer) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(ASK_CHANNEL, ctx.getString(R.string.channel_ask), NotificationManager.IMPORTANCE_HIGH))
            fun act(action: String, n: Int) = PendingIntent.getService(ctx, n, Intent(ctx, TransferService::class.java).setAction(action).putExtra(EXTRA_OFFER, o.id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val open = PendingIntent.getActivity(ctx, 4, Intent(ctx, SessionActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            nm.notify(2, Notification.Builder(ctx, ASK_CHANNEL).setSmallIcon(R.drawable.ic_stat).setContentTitle(ctx.getString(R.string.ask_title)).setContentText(Asking.describe(ctx, o))
                .setStyle(Notification.BigTextStyle().bigText(Asking.describe(ctx, o))).setContentIntent(open).setAutoCancel(true).setTimeoutAfter(60_000)
                .addAction(Notification.Action.Builder(null, ctx.getString(R.string.decline), act(ACTION_DECLINE, 2)).build())
                .addAction(Notification.Action.Builder(null, ctx.getString(R.string.accept), act(ACTION_ACCEPT, 3)).build()).build())
        }
    }
}

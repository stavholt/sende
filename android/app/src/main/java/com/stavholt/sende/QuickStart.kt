package com.stavholt.sende

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.TileService

/** Shortcuts from holding the app icon, and a button for Android's Quick Settings. */
object QuickStart {
    const val SEND = "com.stavholt.sende.QUICK_SEND"

    fun receive(ctx: Context): Intent = open(ctx, Session.Mode.RECEIVE)

    private fun open(ctx: Context, mode: Session.Mode) = Intent(ctx, SessionActivity::class.java)
        .setAction(Intent.ACTION_VIEW).putExtra(SessionActivity.EXTRA_MODE, mode.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun addShortcuts(ctx: Context) {
        val m = ctx.getSystemService(ShortcutManager::class.java) ?: return
        fun shortcut(id: String, label: Int, icon: Int, intent: Intent) = ShortcutInfo.Builder(ctx, id)
            .setShortLabel(ctx.getString(label)).setIcon(Icon.createWithResource(ctx, icon)).setIntent(intent).build()
        try {
            m.dynamicShortcuts = listOf(
                shortcut("send", R.string.send, R.drawable.shortcut_send, Intent(ctx, MainActivity::class.java).setAction(SEND)),
                shortcut("receive", R.string.receive_title, R.drawable.shortcut_receive, open(ctx, Session.Mode.RECEIVE)),
                shortcut("computer", R.string.computer_title, R.drawable.shortcut_computer, open(ctx, Session.Mode.BOTH)),
            )
        } catch (_: IllegalStateException) {} // Android limits how often this may run
    }
}

/** "Receive files" in Quick Settings. */
class ReceiveTile : TileService() {
    override fun onClick() {
        val i = QuickStart.receive(this)
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 5, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        else @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated") startActivityAndCollapse(i)
    }
}

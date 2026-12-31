package com.stavholt.sende

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import com.stavholt.sende.core.Invite
import com.stavholt.sende.core.RoomLink

/** What happens with a QR code that Sende shows. CodeActivity reads it with the camera. */
object Scanner {
    private val PAGE = Regex("^http://[0-9.]+:\\d+/\\?pin=\\d+$")
    private fun roomIn(code: String) = if (Session.roomsReady && code.startsWith(Session.roomUrl(""))) RoomLink.readCode(code.substringAfter('#')) else null
    /** Something Sende shows, so not just any QR code. */
    fun isOurs(code: String) = Invite.read(code) != null || roomIn(code) != null || PAGE.matches(code)

    fun open(activity: Activity, code: String) {
        val invite = Invite.read(code)
        val room = roomIn(code)
        when {
            invite != null -> try { Session.meet(activity, invite) } catch (e: Exception) { return Toast.makeText(activity, activity.getString(R.string.start_failed, e.message ?: ""), Toast.LENGTH_LONG).show() }
            room != null -> Session.room(activity, room, false)
            // Another phone's Sende page, or an older Sende on the computer: that works in the browser.
            PAGE.matches(code) -> return try { activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(code))) } catch (e: ActivityNotFoundException) { say(activity, R.string.scan_bad) }
            else -> return say(activity, R.string.scan_bad)
        }
        activity.startActivity(Intent(activity, SessionActivity::class.java))
    }

    private fun say(a: Activity, text: Int) = Toast.makeText(a, text, Toast.LENGTH_LONG).show()
}

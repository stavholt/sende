package com.stavholt.sende

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper

/** One question at a time: may the laptop do this? */
object Approval {
    class Question(val title: String, val text: String, val done: (Boolean) -> Unit)
    @Volatile var now: Question? = null
        private set
    private val main = Handler(Looper.getMainLooper())
    private const val CHANNEL = "approve"
    private const val NOTE = 71

    /**
     * The laptop opens the question on the phone's screen, because Android doesn't let apps do that from the background.
     * If that doesn't work, tapping the notification does the same.
     */
    fun ask(c: Context, title: String, text: String, done: (Boolean) -> Unit) = main.post {
        answer(c, now, false)
        val q = Question(title, text, done)
        now = q
        val m = c.getSystemService(NotificationManager::class.java)
        m.createNotificationChannel(NotificationChannel(CHANNEL, "Questions from the laptop", NotificationManager.IMPORTANCE_HIGH))
        val open = PendingIntent.getActivity(c, NOTE, Intent(c, ApproveActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        m.notify(NOTE, android.app.Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText("$text. Tap to answer.").setContentIntent(open).setAutoCancel(true).setTimeoutAfter(WAIT).build())
        main.postDelayed({ answer(c, q, false) }, WAIT)
    }

    /** The question itself is on the screen now. */
    fun shown(c: Context) = c.getSystemService(NotificationManager::class.java).cancel(NOTE)

    fun answer(c: Context, q: Question?, yes: Boolean) {
        if (q == null || now !== q) return
        now = null
        c.getSystemService(NotificationManager::class.java).cancel(NOTE)
        q.done(yes)
    }
    const val WAIT = 60_000L
}

/** Asks for the fingerprint, or the phone's PIN when there is none. Only the phone's own debugging and Sende can open it. */
class ApproveActivity : Activity() {
    private var stop: CancellationSignal? = null
    private var asked: Approval.Question? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setShowWhenLocked(true); setTurnScreenOn(true)
        show()
    }
    override fun onNewIntent(i: Intent) { super.onNewIntent(i); show() }

    private fun show() {
        val q = Approval.now ?: return finish()
        if (q === asked) return
        stop?.cancel()
        asked = q
        Approval.shown(this)
        fun end(yes: Boolean) { if (asked !== q) return; Approval.answer(this, q, yes); finish() }
        if (!getSystemService(KeyguardManager::class.java).isDeviceSecure) {
            // A phone without any lock has no finger to ask for.
            Sheet(this, q.title).text(q.text).buttons(R.string.decline, R.string.accept, onSecondary = { end(false) }) { end(true) }.onClose { end(false) }.show()
            return
        }
        val prompt = BiometricPrompt.Builder(this).setTitle(q.title).setSubtitle(q.text)
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT >= 30) prompt.setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL) else prompt.setDeviceCredentialAllowed(true)
        val cancel = CancellationSignal().also { stop = it }
        prompt.build().authenticate(cancel, mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(r: BiometricPrompt.AuthenticationResult) = end(true)
            override fun onAuthenticationError(code: Int, text: CharSequence) = end(false)
        })
    }

    override fun onDestroy() { if (isFinishing) asked?.let { Approval.answer(this, it, false) }; super.onDestroy() }
}

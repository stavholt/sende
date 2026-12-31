package com.stavholt.sende

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.graphics.Path
import android.graphics.RenderEffect
import android.graphics.Shader
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.view.ViewAnimationUtils
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.view.animation.PathInterpolator
import android.widget.ImageView
import android.widget.TextView
import kotlin.math.hypot

/**
 * The app's motion. Every movement says something (connected, saved, opened from here), lasts under
 * 400 ms, and is skipped when the person has turned animations off in Android's settings.
 */
object Motion {
    private val smooth = PathInterpolator(0.2f, 0f, 0f, 1f)
    val on: Boolean get() = ValueAnimator.areAnimatorsEnabled()

    /** Where the finger last was, so dialogs can grow out of the thing that was tapped. */
    var touchX = -1f
        private set
    var touchY = -1f
        private set

    fun touched(e: MotionEvent) {
        if (e.actionMasked == MotionEvent.ACTION_DOWN || e.actionMasked == MotionEvent.ACTION_UP) {
            touchX = e.rawX
            touchY = e.rawY
        }
    }

    private fun blur(v: View, radius: Float) {
        if (Build.VERSION.SDK_INT >= 31) v.setRenderEffect(if (radius < 0.5f) null else RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.DECAL))
    }

    /** Fades and blurs out, runs [change], then comes back in. */
    private fun through(v: View, change: () -> Unit) {
        val max = 6 * v.resources.displayMetrics.density
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 110
            addUpdateListener { v.alpha = 1 - it.animatedFraction; blur(v, max * it.animatedFraction) }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(a: Animator) {
                    change()
                    ValueAnimator.ofFloat(1f, 0f).apply {
                        duration = 170
                        interpolator = DecelerateInterpolator()
                        addUpdateListener { val f = it.animatedValue as Float; v.alpha = 1 - f; blur(v, max * f) }
                        start()
                    }
                }
            })
            start()
        }
    }

    /** One text turns into another. Safe to call on every refresh. */
    fun morph(v: TextView, value: CharSequence) {
        val target = v.getTag(R.id.motion_target)?.toString() ?: v.text.toString()
        if (target == value.toString()) return
        v.setTag(R.id.motion_target, value.toString())
        // Always lands on the newest text, even if it changed again on the way.
        if (!on || !v.isLaidOut || v.text.isEmpty()) v.text = value else through(v) { v.text = v.getTag(R.id.motion_target).toString() }
    }

    fun swapIcon(v: ImageView, icon: Int) {
        if (!on || !v.isLaidOut) v.setImageResource(icon) else through(v) { v.setImageResource(icon) }
    }

    /** A short beat that confirms something happened. */
    fun pulse(v: View, by: Float = 1.25f) {
        if (!on) return
        v.animate().cancel()
        v.scaleX = 1f
        v.scaleY = 1f
        v.animate().scaleX(by).scaleY(by).setDuration(120).setInterpolator(smooth).withEndAction {
            v.animate().scaleX(1f).scaleY(1f).setDuration(240).setInterpolator(OvershootInterpolator(2.5f)).start()
        }.start()
    }

    /** Rows arrive one after another. Only the first few, so nobody waits for a long list. */
    fun stagger(views: List<View>) {
        if (!on) return
        val rise = 14 * (views.firstOrNull() ?: return).resources.displayMetrics.density
        views.take(8).forEachIndexed { i, v ->
            v.alpha = 0f
            v.translationY = rise
            v.animate().alpha(1f).translationY(0f).setStartDelay(i * 35L).setDuration(220).setInterpolator(smooth).withEndAction { v.animate().startDelay = 0 }.start()
        }
    }

    fun children(g: ViewGroup): List<View> = (0 until g.childCount).map(g::getChildAt)

    /** Uncovers a view through a growing circle. */
    fun reveal(v: View, x: Int = v.width / 2, y: Int = v.height / 3) {
        if (!on || !v.isAttachedToWindow) return
        val far = hypot(maxOf(x, v.width - x).toFloat(), maxOf(y, v.height - y).toFloat())
        ViewAnimationUtils.createCircularReveal(v, x, y, 0f, far).apply { duration = 320; interpolator = smooth; start() }
    }

    /** Moves a view to its own place along a curve, starting [dx], [dy] away. */
    fun arcIn(v: View, dx: Float, dy: Float, end: () -> Unit) {
        val path = Path().apply { moveTo(dx, dy); quadTo(dx * 0.9f, -kotlin.math.abs(dy) * 0.7f, 0f, 0f) }
        ObjectAnimator.ofFloat(v, View.TRANSLATION_X, View.TRANSLATION_Y, path).apply {
            duration = 380
            interpolator = smooth
            addListener(object : AnimatorListenerAdapter() { override fun onAnimationEnd(a: Animator) = end() })
            start()
        }
    }

    /** The edge of a card breathes while something is happening. Returns the animation to cancel later. */
    fun glow(v: View): ValueAnimator? {
        val edge = v.context.getDrawable(R.drawable.glow)?.mutate() ?: return null
        v.foreground = edge
        edge.alpha = 150
        if (!on) return null
        return ValueAnimator.ofInt(40, 255).apply {
            duration = 900
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener { edge.alpha = it.animatedValue as Int }
            start()
        }
    }

    /** A dialog grows out of the last tap and, with [back], shrinks into it again. */
    fun genie(sheet: View, back: Boolean, end: () -> Unit = {}) {
        if (!on || touchX < 0) { end(); return }
        val at = IntArray(2)
        sheet.getLocationOnScreen(at)
        sheet.pivotX = sheet.width / 2f
        sheet.pivotY = sheet.height / 2f
        val dx = touchX - at[0] - sheet.width / 2f
        val dy = touchY - at[1] - sheet.height / 2f
        // Narrow before short, like something being poured through the button.
        ValueAnimator.ofFloat(if (back) 1f else 0f, if (back) 0f else 1f).apply {
            duration = if (back) 190 else 280
            interpolator = if (back) PathInterpolator(0.4f, 0f, 1f, 1f) else smooth
            addUpdateListener {
                val f = it.animatedValue as Float
                sheet.scaleX = 0.12f + 0.88f * f * f.coerceAtLeast(0.35f)
                sheet.scaleY = 0.2f + 0.8f * f
                sheet.translationX = dx * (1 - f) * 0.9f
                sheet.translationY = dy * (1 - f) * 0.9f
                sheet.alpha = (f * 2.5f).coerceAtMost(1f)
            }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(a: Animator) {
                    if (!back) { sheet.scaleX = 1f; sheet.scaleY = 1f; sheet.translationX = 0f; sheet.translationY = 0f; sheet.alpha = 1f }
                    end()
                }
            })
            start()
        }
    }
}

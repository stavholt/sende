package com.stavholt.sende

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import android.view.animation.DecelerateInterpolator

/** A progress ring that turns into a ticked box when its file is finished. */
class RingCheck @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val track = context.getColor(R.color.line)
    private val active = context.getColor(R.color.primary)
    private val green = context.getColor(R.color.green)
    private val onGreen = context.getColor(R.color.paper)
    private val box = RectF()
    private val tick = Path()
    private val drawn = Path()
    private val measure = PathMeasure()

    private var target = 0f
    private var shown = 0f
    private var check = 0f // 0 = ring, 1 = ticked box
    private var checked = false
    private var moving: ValueAnimator? = null
    private var checking: ValueAnimator? = null

    fun setProgress(value: Float) {
        val v = value.coerceIn(0f, 1f)
        if (checked) { checking?.cancel(); checked = false; check = 0f }
        if (v == target) return
        target = v
        moving?.cancel()
        if (!Motion.on || !isLaidOut) { shown = v; invalidate(); return }
        moving = ValueAnimator.ofFloat(shown, v).apply {
            duration = 350
            addUpdateListener { shown = it.animatedValue as Float; invalidate() }
            start()
        }
    }

    /** [animate] is false when the row is only being redrawn, for example after turning the phone. */
    fun setChecked(animate: Boolean) {
        if (checked) return
        checked = true
        target = 1f
        moving?.cancel()
        if (!animate || !Motion.on) { shown = 1f; check = 1f; invalidate(); return }
        val from = shown
        checking = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 380
            interpolator = DecelerateInterpolator()
            addUpdateListener { check = it.animatedValue as Float; shown = from + (1 - from) * (check * 3).coerceAtMost(1f); invalidate() }
            start()
        }
    }

    override fun onDraw(canvas: Canvas) {
        val size = minOf(width, height).toFloat()
        val w = size * 0.11f
        line.strokeWidth = w
        box.set(w / 2, w / 2, size - w / 2, size - w / 2)
        val turn = ((check - 0.2f) / 0.5f).coerceIn(0f, 1f)
        // The circle's corners tighten until it's a rounded box.
        val radius = box.width() / 2 * (1 - turn) + size * 0.3f * turn
        if (turn < 1f) {
            line.color = track
            canvas.drawRoundRect(box, radius, radius, line)
            line.color = active
            if (turn > 0f) canvas.drawRoundRect(box, radius, radius, line)
            else if (shown > 0f) canvas.drawArc(box, -90f, 360 * shown, false, line)
        }
        if (turn > 0f) {
            fill.color = green
            fill.alpha = (255 * turn).toInt()
            val r = radius + w / 2
            canvas.drawRoundRect(0f, 0f, size, size, r, r, fill)
        }
        val t = ((check - 0.45f) / 0.55f).coerceIn(0f, 1f)
        if (t > 0f) {
            tick.rewind()
            tick.moveTo(size * 0.28f, size * 0.52f)
            tick.lineTo(size * 0.44f, size * 0.67f)
            tick.lineTo(size * 0.73f, size * 0.35f)
            measure.setPath(tick, false)
            drawn.rewind()
            measure.getSegment(0f, measure.length * t, drawn, true)
            line.color = onGreen
            canvas.drawPath(drawn, line)
        }
    }

    override fun onDetachedFromWindow() {
        moving?.cancel()
        checking?.end()
        super.onDetachedFromWindow()
    }
}

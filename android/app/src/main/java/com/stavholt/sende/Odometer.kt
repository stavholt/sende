package com.stavholt.sende

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.util.AttributeSet
import android.util.TypedValue
import android.view.View
import android.view.animation.PathInterpolator
import kotlin.math.ceil

/** A number whose digits roll to their new value, like a mileage counter. */
class Odometer @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = context.getColor(R.color.strong)
        textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 16f, resources.displayMetrics)
        typeface = Typeface.create(resources.getFont(R.font.manrope), 600, false)
        fontFeatureSettings = "tnum"
    }
    private var old = ""
    private var now = ""
    private var at = 1f
    private var roll: ValueAnimator? = null

    fun setText(value: String) {
        if (value == now) return
        old = now
        now = value
        contentDescription = value
        roll?.cancel()
        at = 1f
        if (old.length != now.length) requestLayout()
        if (!Motion.on || !isLaidOut || old.isEmpty()) { invalidate(); return }
        at = 0f
        roll = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 320
            interpolator = PathInterpolator(0.2f, 0f, 0f, 1f)
            addUpdateListener { at = it.animatedValue as Float; invalidate() }
            start()
        }
    }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val f = paint.fontMetrics
        setMeasuredDimension(resolveSize(ceil(paint.measureText(now)).toInt() + 1, widthSpec), resolveSize(ceil(f.descent - f.ascent).toInt(), heightSpec))
    }

    override fun onDraw(canvas: Canvas) {
        val h = height.toFloat()
        val base = -paint.fontMetrics.ascent
        canvas.clipRect(0f, 0f, width.toFloat(), h)
        // Compared from the right, so ones stay under ones when 9% becomes 10%.
        var x = width - paint.measureText(now)
        for (i in now.indices) {
            val c = now[i].toString()
            val before = old.getOrNull(old.length - now.length + i)?.toString()
            if (at < 1f && before != c) {
                paint.alpha = (255 * (1 - at)).toInt()
                if (before != null) canvas.drawText(before, x, base - h * at, paint)
                paint.alpha = (255 * at).toInt()
                canvas.drawText(c, x, base + h * (1 - at), paint)
                paint.alpha = 255
            } else canvas.drawText(c, x, base, paint)
            x += paint.measureText(c)
        }
    }

    override fun onDetachedFromWindow() {
        roll?.cancel()
        super.onDetachedFromWindow()
    }
}

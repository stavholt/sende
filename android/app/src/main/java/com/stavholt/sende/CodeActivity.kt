package com.stavholt.sende

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraAccessException
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.Image
import android.media.ImageReader
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.provider.Settings
import android.util.Log
import android.util.Size
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.WindowInsets
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/**
 * Sende's own scanner for the code on the laptop. Works at once and without internet, which Google's doesn't
 * always. It needs the camera permission.
 */
class CodeActivity : Activity(), TextureView.SurfaceTextureListener {
    private lateinit var view: TextureView
    private lateinit var hint: TextView
    private lateinit var again: Button
    private val thread = HandlerThread("sende-scan").apply { start() }
    private val work by lazy { Handler(thread.looper) }
    private var camera: CameraDevice? = null
    private var frames: ImageReader? = null
    private var size = Size(1280, 720)
    private var turned = 90
    private var opening = false
    @Volatile private var found = false
    private val reader = QRCodeReader()
    private val hints = mapOf(DecodeHintType.TRY_HARDER to true)
    private var pixels = ByteArray(0)

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        view = TextureView(this).apply { surfaceTextureListener = this@CodeActivity }
        val dp = resources.displayMetrics.density
        fun label(size: Float) = TextView(this).apply { setTextColor(Color.WHITE); textSize = size; gravity = Gravity.CENTER; setPadding((28 * dp).toInt(), 0, (28 * dp).toInt(), 0) }
        val top = label(20f).apply { text = "Scan the code on the laptop"; setTypeface(typeface, android.graphics.Typeface.BOLD) }
        hint = label(15f).apply { text = HELP; accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        again = Button(this, null, 0, R.style.Btn).apply { visibility = View.GONE }
        val close = Button(this, null, 0, R.style.Btn).apply { text = getString(R.string.cancel); setOnClickListener { finish() } }
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(view, FrameLayout.LayoutParams(-1, -1))
            addView(Frame(this@CodeActivity), FrameLayout.LayoutParams(-1, -1))
        }
        val head = FrameLayout.LayoutParams(-1, -2, Gravity.TOP)
        val foot = android.widget.LinearLayout(this).apply { orientation = android.widget.LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; addView(hint); for (b in listOf(again, close)) addView(b, android.widget.LinearLayout.LayoutParams((220 * dp).toInt(), -2).apply { topMargin = (12 * dp).toInt() }) }
        val low = FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM)
        root.addView(top, head); root.addView(foot, low)
        root.setOnApplyWindowInsetsListener { _, i ->
            val (t, b) = if (android.os.Build.VERSION.SDK_INT >= 30) i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()).let { it.top to it.bottom } else @Suppress("DEPRECATION") (i.systemWindowInsetTop to i.systemWindowInsetBottom)
            head.topMargin = t + (28 * dp).toInt(); low.bottomMargin = b + (24 * dp).toInt(); top.layoutParams = head; foot.layoutParams = low
            i
        }
        setContentView(root)
        if (!allowed() && state == null) requestPermissions(arrayOf(Manifest.permission.CAMERA), 1)
    }

    private fun allowed() = checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    override fun onRequestPermissionsResult(code: Int, asked: Array<String>, given: IntArray) {
        if (allowed()) return open()
        // Refused twice: Android doesn't ask again, only its settings can change it.
        trouble("Sende needs the camera to scan the code.", "Allow the camera") {
            if (shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) requestPermissions(arrayOf(Manifest.permission.CAMERA), 1)
            else startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        }
    }

    private fun trouble(text: String, button: String = "Try again", action: () -> Unit = ::open) = runOnUiThread {
        if (isFinishing || isDestroyed) return@runOnUiThread
        hint.text = text
        again.text = button; again.visibility = View.VISIBLE
        again.setOnClickListener { again.visibility = View.GONE; hint.text = HELP; action() }
    }

    override fun onResume() { super.onResume(); if (allowed()) open() }
    override fun onPause() { close(); super.onPause() }
    override fun onDestroy() { thread.quitSafely(); super.onDestroy() }

    override fun onSurfaceTextureAvailable(s: SurfaceTexture, w: Int, h: Int) { if (allowed()) open() }
    override fun onSurfaceTextureSizeChanged(s: SurfaceTexture, w: Int, h: Int) = fit()
    override fun onSurfaceTextureDestroyed(s: SurfaceTexture) = true
    override fun onSurfaceTextureUpdated(s: SurfaceTexture) {}

    // ------------------------------------------------------------ the camera

    @SuppressLint("MissingPermission")
    private fun open() {
        if (camera != null || opening || !view.isAvailable || found) return
        val m = getSystemService(CameraManager::class.java)
        try {
            val id = m.cameraIdList.firstOrNull { m.getCameraCharacteristics(it)[CameraCharacteristics.LENS_FACING] == CameraCharacteristics.LENS_FACING_BACK } ?: m.cameraIdList.firstOrNull() ?: return trouble("This phone has no camera.")
            val c = m.getCameraCharacteristics(id)
            turned = c[CameraCharacteristics.SENSOR_ORIENTATION] ?: 90
            // Sharp enough for a code across the desk, small enough to read many times a second.
            size = c[CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP]!!.getOutputSizes(ImageFormat.YUV_420_888).filter { it.width <= 1920 && it.height <= 1080 }.maxByOrNull { it.width * it.height } ?: size
            fit()
            opening = true
            m.openCamera(id, object : CameraDevice.StateCallback() {
                override fun onOpened(d: CameraDevice) { opening = false; if (isFinishing || isDestroyed) return d.close(); camera = d; try { show(d, c) } catch (e: Exception) { Log.i("Sende", "scanner", e); close(); trouble("The camera didn't start.") } }
                override fun onDisconnected(d: CameraDevice) { opening = false; close(); d.close(); trouble(BUSY) }
                override fun onError(d: CameraDevice, error: Int) { opening = false; close(); d.close(); trouble(if (error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE) BUSY else "The camera didn't start.") }
            }, Handler(mainLooper))
        } catch (e: CameraAccessException) {
            opening = false
            trouble(if (e.reason == CameraAccessException.CAMERA_IN_USE || e.reason == CameraAccessException.MAX_CAMERAS_IN_USE) BUSY else "The camera didn't start.")
        } catch (e: Exception) { opening = false; Log.i("Sende", "scanner", e); trouble("The camera didn't start.") }
    }

    @Suppress("DEPRECATION")
    private fun show(d: CameraDevice, c: CameraCharacteristics) {
        val picture = Surface(view.surfaceTexture!!.apply { setDefaultBufferSize(size.width, size.height) })
        val r = ImageReader.newInstance(size.width, size.height, ImageFormat.YUV_420_888, 2).also { frames = it }
        r.setOnImageAvailableListener({ it.acquireLatestImage()?.use(::read) }, work)
        val request = d.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
            addTarget(picture); addTarget(r.surface)
            if (CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE in (c[CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES] ?: IntArray(0))) set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
        }.build()
        d.createCaptureSession(listOf(picture, r.surface), object : CameraCaptureSession.StateCallback() {
            override fun onConfigured(s: CameraCaptureSession) { try { if (camera === d) s.setRepeatingRequest(request, null, work) } catch (e: Exception) { Log.i("Sende", "scanner", e) } }
            override fun onConfigureFailed(s: CameraCaptureSession) = trouble("The camera didn't start.")
        }, Handler(mainLooper))
    }

    private fun close() { camera?.close(); camera = null; val r = frames; frames = null; if (r != null) work.post { r.close() } }

    /** Fills the screen without stretching the picture, however the phone is held. */
    private fun fit() {
        val w = view.width.toFloat(); val h = view.height.toFloat()
        if (w == 0f || h == 0f) return
        @Suppress("DEPRECATION") val held = windowManager.defaultDisplay.rotation * 90
        // Android turns the picture upright for a phone held upright. Then its long side is up.
        val upright = (turned - held + 360) % 180 == 90
        val pw = (if (upright) size.height else size.width).toFloat(); val ph = (if (upright) size.width else size.height).toFloat()
        val f = maxOf(w / pw, h / ph)
        val m = Matrix()
        if (held == 90 || held == 270) {
            // On its side the picture still comes as if upright, so it's turned back.
            m.setScale(size.height * f / w, size.width * f / h, w / 2, h / 2)
            m.postRotate(-held.toFloat(), w / 2, h / 2)
        } else m.setScale(pw * f / w, ph * f / h, w / 2, h / 2)
        view.setTransform(m)
    }

    // ------------------------------------------------------------ the code

    private fun read(i: Image) {
        if (found) return
        val p = i.planes[0]
        val n = p.buffer.remaining()
        if (pixels.size < n) pixels = ByteArray(n)
        p.buffer.get(pixels, 0, n)
        val source = PlanarYUVLuminanceSource(pixels, p.rowStride, i.height, 0, 0, i.width, i.height, false)
        val text = decode(source) ?: decode(source.invert()) ?: return
        runOnUiThread { got(text) }
    }

    private fun decode(s: LuminanceSource): String? = try { reader.decode(BinaryBitmap(HybridBinarizer(s)), hints).text } catch (_: ReaderException) { null } finally { reader.reset() }

    private fun got(text: String) {
        if (found || isFinishing) return
        if (!Scanner.isOurs(text)) { hint.text = getString(R.string.scan_bad); return }
        found = true
        view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
        close()
        Scanner.open(this, text)
        finish()
    }

    /** The bright square in the middle. */
    private class Frame(a: Activity) : View(a) {
        private val dp = resources.displayMetrics.density
        private val dark = Paint().apply { color = 0x99000000.toInt() }
        private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; style = Paint.Style.STROKE; strokeWidth = 3 * dp }
        override fun onDraw(c: Canvas) {
            val s = minOf(width, height) * 0.72f
            val r = RectF((width - s) / 2, (height - s) / 2, (width + s) / 2, (height + s) / 2)
            c.drawPath(Path().apply { fillType = Path.FillType.EVEN_ODD; addRect(0f, 0f, width.toFloat(), height.toFloat(), Path.Direction.CW); addRoundRect(r, 24 * dp, 24 * dp, Path.Direction.CW) }, dark)
            c.drawRoundRect(r, 24 * dp, 24 * dp, edge)
        }
    }

    private companion object {
        const val HELP = "In Sende on the laptop, click Show QR code and point the camera at it."
        const val BUSY = "Another app is using the camera. End the video call or close that app, then try again."
    }
}

package com.stavholt.sende

import android.Manifest
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import com.stavholt.sende.core.Link
import com.stavholt.sende.core.PeerSender
import com.stavholt.sende.core.RoomLink
import com.stavholt.sende.core.State
import com.stavholt.sende.core.Transfer

/** The transfer screen: two QR codes, one at a time, then live progress. */
class SessionActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private val ticker = object : Runnable {
        override fun run() {
            render()
            if (!isFinishing) asking.tick()
            handler.postDelayed(this, 500)
        }
    }

    private val asking = Asking(this)

    private lateinit var title: TextView
    private lateinit var statusDot: ImageView
    private lateinit var status: TextView
    private lateinit var failBox: View
    private lateinit var failText: TextView
    private lateinit var retryBtn: Button
    private lateinit var altBtn: Button
    private lateinit var qrBox: View
    private lateinit var steps: View
    private lateinit var step1: View
    private lateinit var step2: View
    private lateinit var stepHelp: TextView
    private lateinit var qr: ImageView
    private lateinit var qrText: TextView
    private lateinit var pinText: TextView
    private lateinit var addressText: TextView
    private lateinit var nextBtn: Button
    private lateinit var fastRow: View
    private lateinit var fastSwitch: Switch
    private lateinit var fastHelp: TextView
    private lateinit var switchNetBtn: Button
    private lateinit var showQrBtn: Button
    private lateinit var progressBox: View
    private lateinit var progressTitle: TextView
    private lateinit var percentText: Odometer
    private lateinit var totalBar: ProgressBar
    private lateinit var speedText: TextView
    private lateinit var summaryText: TextView
    private lateinit var fileList: LinearLayout
    private lateinit var emptyText: TextView
    private lateinit var actionBtn: Button
    private lateinit var stopBtn: Button

    private var dotOn = false
    private var qrKey = ""
    private var qrHidden = false
    /** 1 = join the Wi-Fi, 2 = open the page. */
    private var step = 1
    private var ticks = 0
    private var rowsKey = ""
    private val rows = mutableListOf<Row>()
    private val samples = ArrayDeque<Pair<Long, Long>>()

    private class Row(val view: View, val name: TextView, val size: TextView, val bar: RingCheck, val meta: TextView, val note: TextView, val icon: ImageView)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_session)
        Screen.fit(this)
        title = findViewById(R.id.title)
        statusDot = findViewById(R.id.statusDot)
        status = findViewById(R.id.status)
        failBox = findViewById(R.id.failBox)
        failText = findViewById(R.id.failText)
        retryBtn = findViewById(R.id.retryBtn)
        altBtn = findViewById(R.id.altBtn)
        qrBox = findViewById(R.id.qrBox)
        steps = findViewById(R.id.steps)
        step1 = findViewById(R.id.step1)
        step2 = findViewById(R.id.step2)
        stepHelp = findViewById(R.id.stepHelp)
        qr = findViewById(R.id.qr)
        qrText = findViewById(R.id.qrText)
        pinText = findViewById(R.id.pinText)
        addressText = findViewById(R.id.addressText)
        nextBtn = findViewById(R.id.nextBtn)
        fastRow = findViewById(R.id.fastRow)
        fastSwitch = findViewById(R.id.fastSwitch)
        fastHelp = findViewById(R.id.fastHelp)
        switchNetBtn = findViewById(R.id.switchNetBtn)
        showQrBtn = findViewById(R.id.showQrBtn)
        progressBox = findViewById(R.id.progressBox)
        progressTitle = findViewById(R.id.progressTitle)
        percentText = findViewById(R.id.percentText)
        totalBar = findViewById(R.id.totalBar)
        speedText = findViewById(R.id.speedText)
        summaryText = findViewById(R.id.summaryText)
        fileList = findViewById(R.id.fileList)
        emptyText = findViewById(R.id.emptyText)
        actionBtn = findViewById(R.id.actionBtn)
        stopBtn = findViewById(R.id.stopBtn)

        // Turning the phone rebuilds the screen: keep the step, and don't bring the QR code back mid-transfer.
        step = savedInstanceState?.getInt(STATE_STEP, 1) ?: 1
        qrHidden = savedInstanceState?.getBoolean(STATE_QR_HIDDEN) ?: Session.everConnected
        movedOn = savedInstanceState?.getBoolean(STATE_MOVED) ?: false

        stopBtn.setOnClickListener { stopSession() }
        step1.setOnClickListener { step = 1; render() }
        step2.setOnClickListener { step = 2; render() }
        nextBtn.setOnClickListener { step = 2; render() }
        fastSwitch.setOnClickListener {
            Session.wantFast = fastSwitch.isChecked
            startNetwork()
            render()
        }
        showQrBtn.setOnClickListener { qrHidden = false; render() }
        actionBtn.setOnClickListener {
            if (Session.mode != Session.Mode.RECEIVE) Pickers.choose(this) { add(emptyList(), text = it); render() } else MainActivity.received(this)
        }
        switchNetBtn.setOnClickListener {
            if (Session.net is Session.Net.Lan) startNetwork() else Session.useLan(this)
            render()
        }

        // Android 13+ delivers Back here; older versions use onBackPressed below.
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        }

        handleIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt(STATE_STEP, step)
        outState.putBoolean(STATE_MOVED, movedOn)
        outState.putBoolean(STATE_QR_HIDDEN, qrHidden)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        handler.post(ticker)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(ticker)
        asking.stop()
    }

    @Suppress("DEPRECATION")
    private fun handleIntent(intent: Intent?) {
        val shared = Pickers.shared(intent)?.ifEmpty { null }
        val mode = if (!shared.isNullOrEmpty() || Pickers.sharedText(intent) != null) Session.Mode.SEND
        else intent?.getStringExtra(EXTRA_MODE)?.let { runCatching { Session.Mode.valueOf(it) }.getOrNull() }
        val uris: List<Uri> = shared ?: (
            if (Build.VERSION.SDK_INT >= 33) intent?.getParcelableArrayListExtra(EXTRA_URIS, Uri::class.java)
            else intent?.getParcelableArrayListExtra(EXTRA_URIS)
        ) ?: emptyList()
        val text = Pickers.sharedText(intent) ?: intent?.getStringExtra(EXTRA_TEXT)
        val tree = intent?.getStringExtra(EXTRA_TREE)?.let(Uri::parse)
        val newer = intent?.takeIf { it.hasExtra(EXTRA_NEWER) }?.getLongExtra(EXTRA_NEWER, 0)
        // Consume the request so rotating the screen doesn't restart the session.
        for (e in listOf(EXTRA_MODE, EXTRA_URIS, EXTRA_TEXT, EXTRA_TREE, EXTRA_NEWER)) intent?.removeExtra(e)
        intent?.setAction(null)
        val something = uris.isNotEmpty() || text != null || tree != null

        if (mode == null) {
            if (!Session.active) finish()
            return
        }
        // Already sending, or connected to a computer: add to that.
        if (Session.active && mode == Session.Mode.SEND && Session.mode != Session.Mode.RECEIVE) {
            if (something) add(uris, tree, newer, text)
            return
        }
        if (Session.active && Session.mode == mode) return
        if (mode == Session.Mode.SEND && !something) {
            Toast.makeText(this, R.string.nothing_picked, Toast.LENGTH_SHORT).show()
            if (!Session.active) finish()
            return
        }
        try {
            Session.begin(this, mode, uris)
            if (tree != null || text != null) add(emptyList(), tree, newer, text)
        } catch (e: Exception) {
            Toast.makeText(this, getString(R.string.start_failed, e.message ?: ""), Toast.LENGTH_LONG).show()
            finish()
            return
        }
        qrHidden = false
        step = 1
        movedOn = false
        rowsKey = ""
        // A computer is usually on the same Wi-Fi already.
        if (mode == Session.Mode.BOTH) Session.useLan(this) else startNetwork()
    }

    private fun add(uris: List<Uri>, tree: Uri? = null, newer: Long? = null, text: String? = null) {
        if (text != null) Session.addText(text)
        if (uris.isNotEmpty()) added(Session.addFiles(uris))
        if (tree != null) {
            Toast.makeText(this, R.string.reading_folder, Toast.LENGTH_SHORT).show()
            Session.addFolder(tree, newer) { n ->
                if (n > 0) added(n)
                else {
                    Toast.makeText(this, R.string.folder_empty, Toast.LENGTH_LONG).show()
                    // Nothing else to send either: go back instead of waiting for a phone.
                    if (Session.mode == Session.Mode.SEND && Session.backend?.outbox().isNullOrEmpty() && Session.backend?.texts().isNullOrEmpty()) stopSession()
                }
            }
        }
    }

    private fun added(n: Int) = Toast.makeText(this, resources.getQuantityString(R.plurals.added_files, n, n), Toast.LENGTH_SHORT).show()

    // ------------------------------------------------------------ Wi-Fi + permissions

    private fun wifiPermission() =
        if (Build.VERSION.SDK_INT >= 33) Manifest.permission.NEARBY_WIFI_DEVICES else Manifest.permission.ACCESS_FINE_LOCATION

    private fun startNetwork() {
        // The person's own hotspot stays as it is, and so does everyone's internet.
        if (NetUtil.personalHotspot(this) != null) { Session.useLan(this); return }
        val wanted = mutableListOf(wifiPermission())
        if (Build.VERSION.SDK_INT >= 33) wanted.add(Manifest.permission.POST_NOTIFICATIONS)
        val missing = wanted.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty()) Session.startHotspot(this) else requestPermissions(missing.toTypedArray(), REQ_PERMS)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_PERMS || !Session.active) return
        if (checkSelfPermission(wifiPermission()) == PackageManager.PERMISSION_GRANTED) {
            Session.startHotspot(this)
        } else {
            Session.useLan(this)
            Toast.makeText(this, R.string.no_permission_lan, Toast.LENGTH_LONG).show()
        }
        render()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK) return
        when (requestCode) {
            Pickers.REQ_PICK -> add(Pickers.result(data))
            Pickers.REQ_FOLDER -> add(emptyList(), tree = Pickers.folder(this, data))
        }
        render()
    }

    // ------------------------------------------------------------ stopping

    private fun stopSession() {
        Session.end(this)
        finish()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goBack()

    private fun goBack() {
        if (!Session.active) {
            finish()
            return
        }
        Sheet(this, R.string.stop_q)
            .text(getString(R.string.stop_q_msg))
            .buttons(R.string.keep_running, R.string.stop, danger = true, onSecondary = { moveTaskToBack(true) }, onPrimary = ::stopSession)
            .show()
    }

    // ------------------------------------------------------------ drawing

    private fun render() {
        val server = Session.server
        val mode = Session.mode
        if (server == null || mode == null) {
            finish()
            return
        }
        val send = mode != Session.Mode.RECEIVE
        val both = mode == Session.Mode.BOTH
        val room = server as? RoomLink
        title.put(getString(if (room != null) R.string.room_title else if (both) R.string.computer_title else if (send) R.string.send_title else R.string.receive_title))
        actionBtn.put(getString(if (send) R.string.add_files else R.string.open_received))

        // Who's connected?
        val now = System.currentTimeMillis()
        val connected = server.lastClientMs > 0 && now - server.lastClientMs < 12_000
        if (connected && !Session.everConnected) {
            Session.everConnected = true
            qrHidden = true // first connection: make room for the progress list
        }

        if (connected != dotOn) {
            dotOn = connected
            Motion.swapIcon(statusDot, if (connected) R.drawable.dot else R.drawable.dot_off)
            if (connected) Motion.pulse(statusDot, 1.8f)
            status.setTextColor(getColor(if (connected) R.color.green else R.color.muted))
        }

        // Network state
        if (++ticks % 6 == 0) Session.refreshLan(this)
        val net = Session.net
        if (Session.joined && !movedOn && step == 1) { movedOn = true; step = 2 }
        // Set once per pass: hiding and re-showing would redraw the screen on every tick.
        val ready = net is Session.Net.Hotspot || net is Session.Net.Lan || (room != null && room.phase == RoomLink.Phase.WAITING && room.peerName.isEmpty())
        if (net is Session.Net.Room) qrHidden = false
        showQrBtn.put(getString(if (both) R.string.show_address else R.string.show_qr))
        val stuck = room?.phase == RoomLink.Phase.ENDED || (server as? PeerSender)?.phase.let { it == PeerSender.Phase.LOST || it == PeerSender.Phase.HIDDEN }
        failBox.visibility = if (net is Session.Net.Failed || stuck) View.VISIBLE else View.GONE
        qrBox.visibility = if (ready && !qrHidden) View.VISIBLE else View.GONE
        val scanned = Session.invite != null && !Session.everConnected && System.currentTimeMillis() - Session.invitedMs < 15_000
        if (scanned) qrBox.visibility = View.GONE
        showLoading(scanned || net is Session.Net.Off || net is Session.Net.Starting || room?.phase == RoomLink.Phase.CONNECTING)
        // Side by side (wide screens): once connected, the files get the whole width.
        findViewById<View>(R.id.connectPane)?.visibility = if (failBox.visibility == View.VISIBLE || qrBox.visibility == View.VISIBLE || loadingBox.visibility == View.VISIBLE) View.VISIBLE else View.GONE
        showQrBtn.visibility = if (ready && qrHidden) View.VISIBLE else View.GONE
        when (net) {
            is Session.Net.Off, is Session.Net.Starting -> Motion.morph(status, getString(R.string.starting_wifi))
            is Session.Net.Failed -> {
                Motion.morph(status, getString(R.string.wifi_problem))
                failText.put(getString(net.message))
                when {
                    net.needsLocation -> {
                        retryBtn.setText(R.string.open_location)
                        retryBtn.setOnClickListener { startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)) }
                        altBtn.visibility = View.VISIBLE
                    }
                    net.lan -> {
                        retryBtn.setText(R.string.try_again)
                        retryBtn.setOnClickListener { Session.useLan(this); render() }
                        altBtn.visibility = View.VISIBLE
                    }
                    else -> {
                        retryBtn.setText(R.string.try_again)
                        retryBtn.setOnClickListener { startNetwork(); render() }
                        altBtn.visibility = View.VISIBLE
                    }
                }
                if (net.lan) {
                    altBtn.setText(R.string.use_own_wifi_instead)
                    altBtn.setOnClickListener { startNetwork(); render() }
                } else {
                    altBtn.setText(R.string.use_same_wifi)
                    altBtn.setOnClickListener { Session.useLan(this); render() }
                }
                if (net.needsLocation) {
                    // Location may have just been turned on in Settings.
                    if (NetUtil.locationOn(this)) startNetwork()
                }
            }
            is Session.Net.Direct -> drawDirect(server, isolate(net.name), connected)
            is Session.Net.Room -> drawRoom(room!!)
            is Session.Net.Hotspot, is Session.Net.Lan -> {
                val device = isolate(Session.clientName(this))
                when {
                    connected -> Motion.morph(status, getString(R.string.connected_to, device))
                    Session.everConnected -> Motion.morph(status, getString(R.string.reconnecting))
                    Session.invite != null -> Motion.morph(status, getString(if (System.currentTimeMillis() - Session.invitedMs < 15_000) R.string.scan_wait else R.string.scan_far))
                    else -> Motion.morph(status, getString(if (both) R.string.waiting_computer else R.string.waiting_scan))
                }
                drawQr(net)
            }
        }

        drawTexts(server)
        drawDevices(server)
        drawFiles(server, send)

        val p = Session.progress()
        keepAwake(connected && server.transfers.any { it.state == State.ACTIVE })
        if (!both && room == null && Session.completion.update(SystemClock.elapsedRealtime(), p.total, p.finished, server.totalBytes.get())) {
            startActivity(Intent(this, DoneActivity::class.java))
        }
    }

    /** The screen stays on while files are moving. */
    private fun keepAwake(on: Boolean) {
        val flag = android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        if (on) window.addFlags(flag) else window.clearFlags(flag)
    }

    /** The second code came up by itself once; after that the person decides. */
    private var movedOn = false

    /** Straight to or from another phone's Sende. */
    private fun drawDirect(server: Link, name: String, connected: Boolean) {
        val phase = (server as? PeerSender)?.phase
        if (BuildConfig.DEBUG) (server as? PeerSender)?.problem?.let { android.util.Log.i("Sende", "sending failed", it) }
        Motion.morph(status, when (phase) {
            PeerSender.Phase.ASKING -> getString(R.string.waiting_accept, name)
            PeerSender.Phase.NEEDS_PIN -> getString(R.string.pin_ask, name)
            PeerSender.Phase.DECLINED -> getString(R.string.declined_by, name)
            PeerSender.Phase.HIDDEN, PeerSender.Phase.LOST -> getString(R.string.not_connected)
            null -> if (connected) getString(R.string.connected_to, name) else getString(R.string.lost_wait, name)
            else -> getString(R.string.connected_to, name)
        })
        if (phase == PeerSender.Phase.LOST || phase == PeerSender.Phase.HIDDEN) {
            failText.put(getString(if (phase == PeerSender.Phase.HIDDEN) R.string.peer_hidden else R.string.peer_lost, name))
            retryBtn.setText(R.string.try_again)
            retryBtn.setOnClickListener { (Session.server as? PeerSender)?.retry(); render() }
            altBtn.visibility = View.GONE
        }
    }

    private fun drawRoom(room: RoomLink) {
        val name = isolate(room.peerName)
        Motion.morph(status, when (room.phase) {
            RoomLink.Phase.CONNECTING -> getString(R.string.connecting)
            RoomLink.Phase.WAITING -> getString(R.string.waiting_scan)
            RoomLink.Phase.CHECK -> getString(R.string.check_title)
            RoomLink.Phase.THEIR_TURN -> getString(R.string.waiting_check, name)
            RoomLink.Phase.READY -> getString(R.string.connected_to, name)
            RoomLink.Phase.RECONNECTING -> getString(R.string.lost_wait, name)
            RoomLink.Phase.ENDED -> getString(R.string.not_connected)
        })
        if (room.phase == RoomLink.Phase.ENDED) {
            failText.put(when (room.why) {
                RoomLink.Why.NO_ROOM -> getString(R.string.room_none, room.code)
                RoomLink.Why.FULL -> getString(R.string.room_full)
                RoomLink.Why.TIME_UP -> getString(R.string.room_time)
                RoomLink.Why.TOO_MUCH -> getString(R.string.room_much)
                RoomLink.Why.BUSY -> getString(R.string.room_busy)
                RoomLink.Why.UNSAFE -> getString(R.string.room_unsafe)
                RoomLink.Why.LEFT -> getString(R.string.room_left, name)
                else -> getString(R.string.room_unreachable)
            })
            retryBtn.setText(R.string.room_new)
            retryBtn.setOnClickListener { Session.room(this, RoomLink.newCode(), true); qrKey = ""; rowsKey = ""; textsKey = -1; render() }
            altBtn.visibility = View.GONE
            // Two phones picked the same code: just take another one.
            if (room.why == RoomLink.Why.TAKEN) retryBtn.performClick()
        }
        val key = room.code + room.phase
        if (room.phase != RoomLink.Phase.WAITING || key == qrKey) return
        qrKey = key
        for (v in listOf<View>(steps, addressText, nextBtn, fastRow, switchNetBtn)) v.visibility = View.GONE
        qr.visibility = View.VISIBLE
        findViewById<View>(R.id.qrTile)?.visibility = View.VISIBLE
        stepHelp.setText(R.string.room_help)
        qr.setImageBitmap(sharp(Qr.bitmap(Session.roomUrl(room.code))))
        pinText.visibility = View.VISIBLE
        pinText.text = room.code
        qrText.setText(R.string.room_iphone)
    }

    private fun drawQr(net: Session.Net) {
        val key = "$net|${Session.pin}|$step"
        if (key == qrKey) return
        val first = qrKey.isEmpty()
        qrKey = key
        val hotspot = net as? Session.Net.Hotspot
        val joining = hotspot != null && step == 1
        steps.visibility = if (hotspot != null) View.VISIBLE else View.GONE
        val typing = !joining && Session.mode == Session.Mode.BOTH
        val yours = hotspot == null && NetUtil.personalHotspot(this) != null
        switchNetBtn.visibility = if (yours) View.GONE else View.VISIBLE
        qr.visibility = if (typing) View.GONE else View.VISIBLE
        findViewById<View>(R.id.qrTile)?.visibility = qr.visibility // only in the wide layout
        addressText.visibility = if (typing) View.VISIBLE else View.GONE
        nextBtn.visibility = if (joining) View.VISIBLE else View.GONE
        fastRow.visibility = if (joining && Hotspot.canBeFast(this)) View.VISIBLE else View.GONE
        if (hotspot != null) {
            fastSwitch.isChecked = hotspot.fast
            fastHelp.setText(if (Session.wantFast && !hotspot.fast) R.string.fast_failed else if (hotspot.fast) R.string.fast_on else R.string.fast_off)
        }
        step1.isSelected = joining
        step2.isSelected = !joining
        if (joining) {
            stepHelp.setText(if (Session.mode == Session.Mode.BOTH) R.string.computer_step1 else R.string.step1_help)
            qr.setImageBitmap(sharp(Qr.bitmap(NetUtil.wifiQr(hotspot!!.ssid, hotspot.password, hotspot.open))))
            pinText.visibility = View.GONE
            qrText.text = if (hotspot.open) getString(R.string.wifi_open, hotspot.ssid) else getString(R.string.wifi_info, hotspot.ssid, hotspot.password)
        } else {
            val ip = hotspot?.ip ?: (net as Session.Net.Lan).ip
            stepHelp.setText(if (Session.mode == Session.Mode.BOTH) R.string.computer_step else if (hotspot != null) R.string.step2_help else if (yours) R.string.lan_yours else R.string.lan_step)
            qr.setImageBitmap(sharp(Qr.bitmap(Session.url(ip))))
            // A computer can't scan, so it gets the address to type instead.
            addressText.text = Session.address(ip)
            qrText.text = if (typing) getString(R.string.computer_code) else getString(R.string.url_info, Session.address(ip))
            pinText.visibility = View.VISIBLE
            pinText.text = Session.pin
        }
        if (!first) Motion.stagger(listOf<View>(qr, qrText))
        switchNetBtn.setText(if (hotspot != null) R.string.hotspot_trouble else R.string.use_own_wifi_instead)
    }

    /** Keeps QR modules crisp when the ImageView scales them. */
    private fun sharp(b: Bitmap) = b.also { it.density = Bitmap.DENSITY_NONE }

    private fun drawFiles(server: Link, send: Boolean) {
        // One row per file. When several phones download, the row adds them all up.
        class Item(val id: String, val name: String, val size: Long, val files: Int, val out: Boolean, val ts: List<Transfer>)
        val all = server.transfers.toList()
        val outs = all.filter { it.out }
        val phones = maxOf(1, outs.map { it.client }.distinct().size)
        val items = Session.backend?.outbox().orEmpty().map { f -> Item(f.id, f.name, f.size, f.files, true, outs.filter { it.fileId == f.id }) } +
            all.filter { !it.out }.map { Item(it.id, it.name, it.size, 0, false, listOf(it)) }

        val key = items.joinToString("\n") { it.id }
        var fresh = false
        if (key != rowsKey) {
            fresh = true
            val before = rows.size
            rowsKey = key
            fileList.removeAllViews()
            rows.clear()
            val inflater = LayoutInflater.from(this)
            for (it in items) {
                val v = inflater.inflate(R.layout.item_file, fileList, false)
                val row = Row(v, v.findViewById(R.id.name), v.findViewById(R.id.size), v.findViewById(R.id.bar), v.findViewById(R.id.meta), v.findViewById(R.id.note), v.findViewById(R.id.icon))
                row.name.text = it.name
                row.size.text = if (it.files > 0) getString(R.string.folder_size, resources.getQuantityString(R.plurals.files_count, it.files, it.files), Format.size(it.size)) else Format.size(it.size)
                v.findViewById<ImageView>(R.id.icon).setImageResource(if (it.files > 0) R.drawable.ic_folder else fileIcon(it.name))
                v.findViewById<ImageView>(R.id.dir).apply {
                    setImageResource(if (it.out) R.drawable.ic_out else R.drawable.ic_in)
                    setBackgroundResource(if (it.out) R.drawable.bg_dir_out else R.drawable.bg_dir_in)
                    setColorFilter(getColor(if (it.out) R.color.blue else R.color.green))
                }
                if (it.out && it.files == 0) Thumbs.into(row.icon, Session.backend?.uriOf(it.id))
                fileList.addView(v)
                rows.add(row)
            }
            if (rows.size > before) Motion.stagger(Motion.children(fileList).drop(before))
        }
        emptyText.visibility = if (items.isEmpty()) View.VISIBLE else View.GONE
        emptyText.put(getString(if (Session.mode == Session.Mode.BOTH || Session.mode == Session.Mode.ROOM) R.string.empty_both else if (send) R.string.empty_send else R.string.empty_receive))

        var totalSize = 0L
        var totalDone = 0L
        var finished = 0
        items.forEachIndexed { i, it ->
            val row = rows.getOrNull(i) ?: return@forEachIndexed
            val of = if (it.out) phones else 1
            val want = it.size * of
            val bytes = it.ts.sumOf { t -> minOf(t.bytes.get(), t.size) }
            val doneBy = it.ts.count { t -> t.state == State.DONE || t.state == State.SKIPPED }
            // Finished only when every phone has it.
            val state = if (doneBy >= of) it.ts.first().state else it.ts.firstOrNull { t -> t.state == State.FAILED }?.state
            totalSize += want
            totalDone += bytes
            val frac = if (want > 0) bytes.toDouble() / want else if (doneBy >= of) 1.0 else 0.0
            val pct = (frac * 100).toInt().coerceIn(0, 100)
            val (text, color) = when {
                state == State.SKIPPED -> getString(R.string.already_here) to R.color.green
                state == State.DONE && it.out -> getString(R.string.sent) to R.color.green
                state == State.DONE -> getString(R.string.saved) to R.color.green
                state == State.FAILED -> getString(R.string.failed) to R.color.danger
                it.out && of > 1 -> resources.getQuantityString(R.plurals.of_phones, of, doneBy, of) to R.color.muted
                bytes == 0L -> getString(R.string.waiting) to R.color.muted
                it.out -> getString(R.string.sending_pct, pct) to R.color.muted
                else -> getString(R.string.receiving_pct, pct) to R.color.muted
            }
            if (doneBy >= of) finished++
            row.meta.put(text)
            if (state == State.DONE || state == State.SKIPPED) row.bar.setChecked(animate = !fresh) else row.bar.setProgress(frac.toFloat())
            row.meta.setTextColor(getColor(color))
            val saved = if (it.out) null else it.ts.first().savedAs
            if (saved != null && saved.name != it.name) {
                row.note.visibility = View.VISIBLE
                row.note.put(getString(R.string.saved_as, saved.name))
            } else row.note.visibility = View.GONE
            if (saved?.ref != null) {
                if (row.icon.getTag(R.id.thumb_uri) == null) Thumbs.into(row.icon, Uri.parse(saved.ref).takeIf { AndroidBackend.isPicture(saved.name) } )
                row.view.setOnClickListener { Pickers.openFile(this, Uri.parse(saved.ref), saved.name) }
            } else row.view.setOnClickListener(null)
        }

        // Speed over the last ~2 seconds.
        val t = SystemClock.elapsedRealtime()
        samples.addLast(t to server.totalBytes.get())
        while (samples.size > 5) samples.removeFirst()
        val (t0, b0) = samples.first()
        val (t1, b1) = samples.last()
        val rate = if (t1 > t0) (b1 - b0) * 1000.0 / (t1 - t0) else 0.0
        // The card's edge glows only while data is really moving.
        val moving = rate > 50_000 && totalDone < totalSize
        if (moving != (glowing != null)) {
            glowing?.cancel()
            glowing = null
            progressBox.foreground = null
            if (moving) glowing = Motion.glow(progressBox)
        }
        progressBox.visibility = if (totalDone > 0 || finished > 0) View.VISIBLE else View.GONE
        val part = if (totalSize > 0) totalDone.toDouble() / totalSize else 1.0
        percentText.setText(getString(R.string.percent, (part * 100).toInt().coerceIn(0, 100)))
        totalBar.progress = (part * 1000).toInt().coerceIn(0, 1000)
        speedText.put(if (rate > 50_000 && totalDone < totalSize) getString(R.string.speed_left, Format.size(rate.toLong()), timeLeft((totalSize - totalDone) / rate)) else "")
        summaryText.put(getString(R.string.summary, Format.size(totalDone), Format.size(totalSize)))
        progressTitle.put(getString(R.string.files_done, finished, items.size))
    }

        private val loadingBox: View by lazy { findViewById(R.id.loadingBox) }
    private var breathing: ValueAnimator? = null
    private var glowing: ValueAnimator? = null

    /** Something to see straight away while the phone sets up its Wi-Fi, which can take a few seconds. */
    private fun showLoading(show: Boolean) {
        if (show == (loadingBox.visibility == View.VISIBLE)) return
        loadingBox.visibility = if (show) View.VISIBLE else View.GONE
        breathing?.cancel()
        breathing = null
        if (show && Motion.on) breathing = ObjectAnimator.ofFloat(findViewById<View>(R.id.loadingTile), View.ALPHA, 1f, 0.45f).apply {
            duration = 700
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            start()
        }
    }

    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        Motion.touched(e)
        return super.dispatchTouchEvent(e)
    }

    override fun onDestroy() {
        breathing?.cancel()
        glowing?.cancel()
        super.onDestroy()
    }

    private var textsKey = -1

    /** Text and links that arrived. Tap one to copy or open it. */
    private fun drawTexts(server: Link) {
        val mine = Session.backend?.texts().orEmpty()
        val theirs = server.received.toList()
        val key = mine.size * 1000 + theirs.size
        if (key == textsKey) return
        textsKey = key
        val box = findViewById<LinearLayout>(R.id.textBox)
        box.removeAllViews()
        box.visibility = if (key == 0) View.GONE else View.VISIBLE
        fun row(text: String, incoming: Boolean) {
            val v = layoutInflater.inflate(R.layout.item_text, box, false)
            v.findViewById<TextView>(R.id.text).text = text
            v.findViewById<ImageView>(R.id.dir).apply {
                setImageResource(if (incoming) R.drawable.ic_in else R.drawable.ic_out)
                setBackgroundResource(if (incoming) R.drawable.bg_dir_in else R.drawable.bg_dir_out)
                setColorFilter(getColor(if (incoming) R.color.green else R.color.blue))
            }
            v.setOnClickListener { Pickers.showText(this, text) }
            box.addView(v)
        }
        theirs.asReversed().forEach { row(it.text, true) }
        mine.forEach { row(it.text, false) }
    }

    /** With several phones connected, how far each one is. */
    private fun drawDevices(server: Link) {
        val box = findViewById<LinearLayout>(R.id.deviceBox)
        val clients = server.clients.toList()
        box.visibility = if (clients.size > 1) View.VISIBLE else View.GONE
        if (clients.size < 2) return
        while (box.childCount < clients.size) layoutInflater.inflate(R.layout.item_device, box)
        val offered = Session.backend?.outbox().orEmpty().sumOf { it.size }
        clients.forEachIndexed { i, c ->
            val v = box.getChildAt(i)
            val ts = server.transfers.filter { it.client == c.id }
            val outs = ts.filter { it.out }
            v.findViewById<TextView>(R.id.name).put(isolate(Session.clientLabel(this, c.id)))
            v.findViewById<TextView>(R.id.meta).put(
                if (outs.isNotEmpty() && offered > 0) getString(R.string.percent, (outs.sumOf { minOf(it.bytes.get(), it.size) } * 100 / offered).toInt())
                else {
                    val n = ts.count { !it.out && it.state != State.ACTIVE }
                    if (n > 0) resources.getQuantityString(R.plurals.files_count, n, n) else getString(R.string.connected)
                }
            )
        }
    }

    private fun timeLeft(seconds: Double): String {
        if (seconds < 60) return getString(R.string.under_a_minute, maxOf(1, seconds.toInt()))
        val minutes = Math.round(seconds / 60).toInt()
        return resources.getQuantityString(R.plurals.minutes_left, minutes, minutes)
    }

    companion object {
        private const val STATE_STEP = "step"
        private const val STATE_MOVED = "moved"
        private const val STATE_QR_HIDDEN = "qr_hidden"
        const val EXTRA_MODE = "mode"
        const val EXTRA_URIS = "uris"
        const val EXTRA_TEXT = "text"
        const val EXTRA_TREE = "tree"
        const val EXTRA_NEWER = "newer"
        private const val REQ_PERMS = 7
    }
}

object Format {
    fun size(b: Long): String {
        val units = arrayOf("B", "KB", "MB", "GB", "TB")
        var v = b.toDouble()
        var i = 0
        while (v >= 1000 && i < units.size - 1) { v /= 1000; i++ }
        // A space that never breaks, so a number and its unit stay together on one line.
        return if (i == 0) "$b\u00A0B" else String.format(java.util.Locale.US, "%.1f\u00A0%s", v, units[i])
    }
}

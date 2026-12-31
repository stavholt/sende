package com.stavholt.sende

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.text.Html
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import com.stavholt.sende.core.Peer
import com.stavholt.sende.core.RoomLink
import com.stavholt.sende.core.Visibility

/** Home: Transfers (send and receive) and Settings. */
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        Screen.fit(this)
        // The bar at the bottom is dark, so Android's own buttons on it are light.
        if (resources.configuration.screenWidthDp < 560) androidx.core.view.WindowCompat.getInsetsController(window, findViewById(R.id.root)).isAppearanceLightNavigationBars = false
        findViewById<View>(R.id.sendBtn).setOnClickListener {
            Nearby.target = null
            Pickers.choose(this) { send(Intent().putExtra(SessionActivity.EXTRA_TEXT, it)) }
        }
        findViewById<View>(R.id.receiveBtn).setOnClickListener {
            startActivity(Intent(this, SessionActivity::class.java).putExtra(SessionActivity.EXTRA_MODE, Session.Mode.RECEIVE.name))
        }
        findViewById<View>(R.id.scanBtn).setOnClickListener { startActivity(Intent(this, CodeActivity::class.java)) }
        findViewById<View>(R.id.findBtn).setOnClickListener { chooseVisibility() }
        findViewById<View>(R.id.roomBtn).apply { visibility = if (Session.roomsReady) View.VISIBLE else View.GONE; setOnClickListener { room() } }
        if (Session.roomsReady) findViewById<TextView>(R.id.filesStay).setText(R.string.files_stay_rooms)
        phone = PhoneSettings(this)
        Extras.addTo(this)
        findViewById<View>(R.id.receivedBtn).setOnClickListener { showReceived() }
        findViewById<View>(R.id.runningBox).setOnClickListener { startActivity(Intent(this, SessionActivity::class.java)) }
        findViewById<View>(R.id.computerBtn).setOnClickListener {
            startActivity(Intent(this, SessionActivity::class.java).putExtra(SessionActivity.EXTRA_MODE, Session.Mode.BOTH.name))
        }
        findViewById<View>(R.id.backupBtn).setOnClickListener { backUp() }
        findViewById<View>(R.id.viewHistory).setOnClickListener { showPage(R.id.pageHistory) }
        findViewById<View>(R.id.navTransfers).setOnClickListener { showPage(R.id.pageTransfers) }
        findViewById<View>(R.id.navHistory).setOnClickListener { showPage(R.id.pageHistory) }
        findViewById<View>(R.id.navSettings).setOnClickListener { showPage(R.id.pageSettings) }
        historyPage = HistoryPage(this)
        findViewById<View>(R.id.forgetBtn).setOnClickListener {
            Store.forgetComputers(this)
            drawComputers()
            toast(R.string.forgotten)
        }
        for ((id, get, set) in listOf(Triple(R.id.gallerySwitch, Store::toGallery, Store::setToGallery), Triple(R.id.jpgSwitch, Store::toJpg, Store::setToJpg))) {
            findViewById<Switch>(id).apply { isChecked = get(this@MainActivity); setOnClickListener { set(this@MainActivity, isChecked) } }
        }
        findViewById<View>(R.id.privacyBtn).setOnClickListener { showPrivacyPolicy() }
        findViewById<View>(R.id.licencesBtn).setOnClickListener {
            Sheet(this, R.string.licences).text(assets.open("licences.txt").use { it.readBytes().decodeToString() }).buttons(null, R.string.done).show()
        }
        findViewById<TextView>(R.id.versionText).text = getString(R.string.app_version, BuildConfig.VERSION_NAME)
        findViewById<View>(R.id.hero).clipToOutline = true
        showPage(savedInstanceState?.getInt("page") ?: R.id.pageTransfers)
        // Once, when the app opens. Not every time someone comes back to it.
        if (savedInstanceState == null) Motion.stagger(listOf<View>(findViewById(R.id.hero), findViewById(R.id.moreWays), findViewById(R.id.recentSection)))
        QuickStart.addShortcuts(this)
        if (savedInstanceState == null) opened(intent)
    }

    private lateinit var phone: PhoneSettings
    private val asking = Asking(this) { connect(it) }
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())
    private val ticker = object : Runnable {
        override fun run() {
            asking.tick()
            drawNearby()
            if (Session.active) drawHero()
            handler.postDelayed(this, 700)
        }
    }

    /** Send to a phone that was found nearby. */
    private fun connect(p: Peer) {
        Nearby.target = p
        Pickers.choose(this, isolate(p.name), { s -> if (!p.mine) s.choice(R.drawable.ic_phone, R.string.pair_choice) { phone.pair(p) } }) { sendTo(emptyList(), it) }
    }

    private fun sendTo(uris: List<android.net.Uri>, text: String?): Boolean {
        val p = Nearby.target ?: return false
        Nearby.target = null
        Session.sendTo(this, p, uris, text)
        startActivity(Intent(this, SessionActivity::class.java))
        return true
    }

    private var nearbyKey = ""

    private fun drawNearby() {
        val v = Store.visibility(this)
        val left = ((Store.everyoneUntil(this) - System.currentTimeMillis()) / 60_000 + 1).toInt().coerceIn(1, 10)
        val sub = when (v) {
            Visibility.EVERYONE -> resources.getQuantityString(R.plurals.find_everyone_left, left, left)
            Visibility.HIDDEN -> getString(R.string.find_hidden)
            Visibility.MINE -> getString(R.string.find_mine)
        }
        val peers = if (Session.active) emptyList() else Nearby.peers
        val key = sub + peers.joinToString { it.sid + it.name + it.mine }
        if (key == nearbyKey) return
        nearbyKey = key
        findViewById<TextView>(R.id.findSub).text = sub
        phone.draw()
        val box = findViewById<android.widget.LinearLayout>(R.id.nearbyList)
        box.removeAllViews()
        box.visibility = if (peers.isEmpty()) View.GONE else View.VISIBLE
        for (p in peers) {
            val row = layoutInflater.inflate(R.layout.item_peer, box, false)
            row.findViewById<TextView>(R.id.name).text = isolate(p.name)
            row.findViewById<TextView>(R.id.meta).setText(if (p.mine) R.string.my_device else R.string.tap_to_send)
            row.setOnClickListener { Nearby.settle(p); connect(p) }
            box.addView(row)
        }
    }

    private fun chooseVisibility() {
        val now = Store.visibility(this)
        val s = Sheet(this, R.string.find_title).text(getString(R.string.find_explain))
        for ((v, icon, label) in listOf(Triple(Visibility.MINE, R.drawable.ic_phone, R.string.find_mine), Triple(Visibility.EVERYONE, R.drawable.ic_wifi, R.string.find_everyone), Triple(Visibility.HIDDEN, R.drawable.ic_shield, R.string.find_hidden)))
            s.choice(icon, getString(label), v == now) { Store.setVisibility(this, v); drawNearby() }
        s.show()
    }

    /** Two phones on different networks. */
    private fun room() {
        Sheet(this, R.string.room_title).text(getString(R.string.room_explain))
            .choice(R.drawable.ic_out, R.string.room_make) { openRoom(RoomLink.newCode(), true) }
            .choice(R.drawable.ic_text, R.string.room_type) { typeCode("") }
            .show()
    }

    private fun typeCode(before: String) {
        val s = Sheet(this, R.string.room_type)
        if (before.isNotEmpty()) s.text(getString(R.string.room_bad_code))
        val f = s.field(R.string.room_code_hint)
        f.inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        f.minLines = 1
        f.gravity = android.view.Gravity.CENTER
        f.textSize = 24f
        f.filters = arrayOf(android.text.InputFilter.AllCaps(), android.text.InputFilter.LengthFilter(9))
        f.setText(before.trim())
        f.selectAll() // typing again replaces the mistake
        s.buttons(R.string.cancel, R.string.connect) {
            val typed = f.text.toString()
            val code = RoomLink.readCode(typed)
            if (code == null) typeCode(typed.ifBlank { " " }) else openRoom(code, false)
        }.show()
    }

    private fun openRoom(code: String, create: Boolean) {
        Session.room(this, code, create)
        startActivity(Intent(this, SessionActivity::class.java))
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(ticker)
        asking.stop()
        Nearby.stopSoon()
        Nearby.onAccepted = null
    }

    override fun onResume() {
        super.onResume()
        Nearby.onAccepted = { startActivity(Intent(this, SessionActivity::class.java)) }
        Nearby.start(this)
        nearbyKey = ""
        handler.post(ticker)
        drawHero()
        showPage(page)
        drawComputers()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        opened(intent)
    }

    private fun opened(intent: Intent?) {
        if (intent?.action == QuickStart.SEND) findViewById<View>(R.id.sendBtn).post { findViewById<View>(R.id.sendBtn).performClick() }
        if (intent?.getBooleanExtra(EXTRA_RECEIVED, false) == true) showReceived()
        // For tests, which can't point a camera at a screen.
        if (BuildConfig.DEBUG) intent?.getStringExtra("code")?.let { Scanner.open(this, it); intent.removeExtra("code") }
        intent?.removeExtra(EXTRA_RECEIVED)
        intent?.setAction(null)
    }

    private fun showReceived() {
        historyPage.choose(com.stavholt.sende.core.History.Tab.RECEIVED)
        showPage(R.id.pageHistory)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("page", page)
    }

    private var page = R.id.pageTransfers

    private fun showPage(id: Int) {
        // Ids can change between app versions, so an unknown one means Home.
        val tabs = mapOf(R.id.pageTransfers to R.id.navTransfers, R.id.pageHistory to R.id.navHistory, R.id.pageSettings to R.id.navSettings)
        val before = page
        page = if (id in tabs) id else R.id.pageTransfers
        for ((p, nav) in tabs) {
            findViewById<View>(p).visibility = if (p == page) View.VISIBLE else View.GONE
            findViewById<View>(nav).isSelected = p == page
        }
        if (page == R.id.pageSettings) drawComputers()
        if (page == R.id.pageHistory) historyPage.draw(arriving = before != page)
        if (before != page && Motion.on) findViewById<View>(page).apply { alpha = 0f; animate().alpha(1f).setDuration(160).start() }
        if (page == R.id.pageTransfers) drawRecent()
    }

    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        Motion.touched(e)
        return super.dispatchTouchEvent(e)
    }

    private lateinit var historyPage: HistoryPage

    /** The last few transfers, with a way to all of them. */
    private fun drawRecent() {
        val last = Store.history(this).all().take(3)
        findViewById<View>(R.id.recentSection).visibility = if (last.isEmpty()) View.GONE else View.VISIBLE
        historyPage.fill(findViewById(R.id.recentList), last) { drawRecent() }
    }

    // ------------------------------------------------------------ backup

    /** Sends only the photos and videos taken since the last backup. */
    private fun backUp() {
        val folder = Store.backupFolder(this)
        if (folder != null) {
            send(Intent().putExtra(SessionActivity.EXTRA_TREE, folder.toString()).putExtra(SessionActivity.EXTRA_NEWER, Store.backupMark(this)))
            return
        }
        Sheet(this, R.string.backup)
            .text(getString(R.string.backup_explain))
            .buttons(R.string.cancel, R.string.choose_folder) { Pickers.pickFolder(this, Pickers.REQ_BACKUP, Pickers.cameraFolder) }
            .show()
    }

    private fun send(what: Intent) = startActivity(what.setClass(this, SessionActivity::class.java).putExtra(SessionActivity.EXTRA_MODE, Session.Mode.SEND.name))

    /** The hero card and "In progress" follow the running session, if there is one. */
    private fun drawHero() {
        val active = Session.active
        val send = Session.mode != Session.Mode.RECEIVE
        findViewById<TextView>(R.id.heroStatus).setText(when {
            !active -> R.string.hero_ready
            Session.everConnected -> R.string.connected
            else -> R.string.waiting_scan
        })
        findViewById<TextView>(R.id.heroTitle).text = if (active && Session.everConnected) isolate(Session.clientName(this)) else getString(R.string.hero_title)
        findViewById<View>(R.id.runningBar).visibility = if (active) View.VISIBLE else View.GONE
        if (!active) return
        val p = Session.progress()
        findViewById<ImageView>(R.id.runningIcon).setImageResource(if (send) R.drawable.ic_out else R.drawable.ic_in)
        findViewById<TextView>(R.id.runningTitle).setText(if (send) R.string.send_title else R.string.receive_title)
        findViewById<TextView>(R.id.runningSub).text = if (p.total > 0) getString(R.string.files_done, p.finished, p.total) else getString(R.string.waiting_scan)
    }

    // ------------------------------------------------------------ settings

    private fun drawComputers() {
        val computers = Store.computers(this)
        findViewById<Button>(R.id.forgetBtn).apply {
            visibility = if (computers > 0) View.VISIBLE else View.GONE
            text = resources.getQuantityString(R.plurals.forget_computers, computers, computers)
        }
    }

    private fun showPrivacyPolicy() {
        val html = assets.open("privacy.html").use { it.readBytes().decodeToString() }.substringAfter("</h2>")
            .let { if (Session.roomsReady) it else it.replace(Regex("<!--rooms-->.*?<!--/rooms-->", RegexOption.DOT_MATCHES_ALL), "") }
        Sheet(this, R.string.privacy_policy).text(Html.fromHtml(html, Html.FROM_HTML_MODE_COMPACT)).buttons(null, R.string.done).show()
    }

    private fun toast(text: Int) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK) return
        if (requestCode == Pickers.REQ_FOLDER) Pickers.folder(this, data)?.let { tree ->
            if (!sendTo(emptyList(), null)) send(Intent().putExtra(SessionActivity.EXTRA_TREE, tree.toString()))
            else Session.addFolder(tree, null) { n -> if (n == 0) toast(R.string.folder_empty) }
        }
        if (requestCode == Pickers.REQ_BACKUP) Pickers.folder(this, data)?.let {
            Store.setBackupFolder(this, it)
            backUp()
        }
        if (requestCode != Pickers.REQ_PICK) return
        val uris = Pickers.result(data)
        if (uris.isEmpty()) {
            Toast.makeText(this, R.string.nothing_picked, Toast.LENGTH_SHORT).show()
            return
        }
        if (sendTo(uris, null)) return
        startActivity(
            Intent(this, SessionActivity::class.java)
                .putExtra(SessionActivity.EXTRA_MODE, Session.Mode.SEND.name)
                .putParcelableArrayListExtra(SessionActivity.EXTRA_URIS, ArrayList(uris))
        )
    }

    companion object {
        const val EXTRA_RECEIVED = "received"

        /** Opens the list of received files. */
        fun received(from: Activity) = from.startActivity(
            Intent(from, MainActivity::class.java).putExtra(EXTRA_RECEIVED, true).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        )
    }
}

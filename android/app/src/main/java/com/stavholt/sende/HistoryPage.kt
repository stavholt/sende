package com.stavholt.sende

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.app.Activity
import android.net.Uri
import android.text.Editable
import android.text.TextWatcher
import android.text.format.DateFormat
import android.transition.AutoTransition
import android.transition.TransitionManager
import android.transition.TransitionSet
import android.view.View
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.stavholt.sende.core.History
import com.stavholt.sende.core.HistoryEntry
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** The History tab: All, Received and Sent, with search. */
class HistoryPage(private val activity: Activity) {
    private var tab = History.Tab.ALL
    private var shown = PAGE
    private val search = activity.findViewById<EditText>(R.id.historySearch)
    private val tabs = mapOf(R.id.tabAll to History.Tab.ALL, R.id.tabReceived to History.Tab.RECEIVED, R.id.tabSent to History.Tab.SENT)

    private val searchBtn = activity.findViewById<ImageButton>(R.id.historySearchBtn)
    private val title = activity.findViewById<View>(R.id.historyTitle)
    private var searching = false

    /** The search button stretches into a search box, and folds back into a button. */
    private fun setSearching(open: Boolean, animate: Boolean = true) {
        if (open == searching) return
        searching = open
        Motion.swapIcon(searchBtn, if (open) R.drawable.ic_close else R.drawable.ic_search)
        searchBtn.contentDescription = activity.getString(if (open) R.string.cancel else R.string.search_files)
        val small = searchBtn.width.takeIf { it > 0 } ?: (48 * activity.resources.displayMetrics.density).toInt()
        val full = (search.parent as View).width
        val keyboard = activity.getSystemService(InputMethodManager::class.java)
        search.visibility = View.VISIBLE
        fun width(w: Int) { search.layoutParams = search.layoutParams.apply { this.width = w } }
        fun finish() {
            if (open) width(ViewGroup.LayoutParams.MATCH_PARENT) else search.visibility = View.INVISIBLE
            title.visibility = if (open) View.INVISIBLE else View.VISIBLE
        }
        if (open && animate) {
            search.requestFocus()
            keyboard.showSoftInput(search, 0)
        }
        if (!open) {
            search.setText("")
            keyboard.hideSoftInputFromWindow(search.windowToken, 0)
            title.visibility = View.VISIBLE
        }
        if (!animate || !Motion.on || full == 0) { title.alpha = 1f; finish(); return }
        title.animate().alpha(if (open) 0f else 1f).setDuration(160).start()
        ValueAnimator.ofInt(if (open) small else full, if (open) full else small).apply {
            duration = 260
            interpolator = PathInterpolator(0.2f, 0f, 0f, 1f)
            addUpdateListener { width(it.animatedValue as Int) }
            addListener(object : AnimatorListenerAdapter() { override fun onAnimationEnd(a: Animator) { if (searching == open) finish() } })
            start()
        }
    }

    init {
        searchBtn.setOnClickListener { setSearching(!searching) }
        for ((id, t) in tabs) activity.findViewById<View>(id).setOnClickListener { tab = t; shown = PAGE; draw() }
        search.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) { shown = PAGE; draw() }
        })
        activity.findViewById<View>(R.id.openFolderBtn).setOnClickListener { Pickers.openReceivedFolder(activity) }
        activity.findViewById<View>(R.id.historyMore).setOnClickListener { shown += PAGE; draw() }
        activity.findViewById<View>(R.id.historyClear).setOnClickListener {
            Sheet(activity, R.string.clear_history)
                .text(activity.getString(R.string.clear_history_text))
                .buttons(R.string.cancel, R.string.clear, danger = true) { Store.history(activity).clear(); draw() }
                .show()
        }
    }

    fun choose(t: History.Tab) {
        tab = t
        shown = PAGE
    }

    /** [arriving] when the tab was just opened: the rows come in one by one. */
    fun draw(arriving: Boolean = false) {
        // After turning the phone, the typed text is still there.
        if (search.text.isNotBlank()) setSearching(true, animate = false)
        for ((id, t) in tabs) activity.findViewById<View>(id).isSelected = t == tab
        val list = Store.history(activity).find(tab, search.text.toString())
        val empty = activity.findViewById<TextView>(R.id.historyEmpty)
        empty.visibility = if (list.isEmpty()) View.VISIBLE else View.GONE
        empty.setText(if (search.text.isBlank()) R.string.no_transfers else R.string.no_matches)
        activity.findViewById<View>(R.id.historyMore).visibility = if (list.size > shown) View.VISIBLE else View.GONE
        activity.findViewById<View>(R.id.historyClear).visibility = if (Store.history(activity).all().isEmpty()) View.GONE else View.VISIBLE
        fill(activity.findViewById(R.id.historyList), list.take(shown)) { draw() }
        if (arriving) Motion.stagger(Motion.children(activity.findViewById<LinearLayout>(R.id.historyList)))
    }

    fun fill(box: LinearLayout, list: List<HistoryEntry>, changed: () -> Unit) {
        box.removeAllViews()
        for (e in list) {
            val v = activity.layoutInflater.inflate(R.layout.item_history, box, false)
            v.findViewById<TextView>(R.id.name).text = e.name
            v.findViewById<ImageView>(R.id.icon).apply {
                setImageResource(fileIcon(e.name))
                if (e.incoming && e.ref.isNotEmpty() && AndroidBackend.isPicture(e.name)) Thumbs.into(this, Uri.parse(e.ref))
            }
            v.findViewById<TextView>(R.id.peer).text = activity.getString(if (e.incoming) R.string.from_peer else R.string.to_peer, e.peer)
            v.findViewById<TextView>(R.id.size).text = Format.size(e.size)
            v.findViewById<TextView>(R.id.date).text = date(e.timeMs)
            v.findViewById<ImageView>(R.id.dir).apply {
                setImageResource(if (e.incoming) R.drawable.ic_in else R.drawable.ic_out)
                setBackgroundResource(if (e.incoming) R.drawable.bg_dir_in else R.drawable.bg_dir_out)
                setColorFilter(activity.getColor(if (e.incoming) R.color.green else R.color.blue))
            }
            v.findViewById<View>(R.id.row).setOnClickListener { toggle(box, v, e, changed) }
            box.addView(v)
        }
    }

    /** Opens a row where it is, and closes any other. */
    private fun toggle(box: LinearLayout, v: View, e: HistoryEntry, changed: () -> Unit) {
        val more = v.findViewById<View>(R.id.more)
        val opening = more.visibility != View.VISIBLE
        TransitionManager.beginDelayedTransition(box.parent.parent as ViewGroup, AutoTransition().setDuration(if (Motion.on) 200 else 0).setOrdering(TransitionSet.ORDERING_TOGETHER))
        for (other in Motion.children(box)) other.findViewById<View>(R.id.more).visibility = View.GONE
        if (!opening) return
        more.visibility = View.VISIBLE
        // The full name, only if the row had to shorten it.
        val cut = (v.findViewById<TextView>(R.id.name).layout?.getEllipsisCount(0) ?: 0) > 0
        v.findViewById<TextView>(R.id.fullName).apply { text = e.name; visibility = if (cut) View.VISIBLE else View.GONE }
        v.findViewById<View>(R.id.removeBtn).setOnClickListener { Store.history(activity).remove(e); changed() }
        v.findViewById<View>(R.id.openBtn).apply {
            visibility = if (e.incoming && e.ref.isNotEmpty()) View.VISIBLE else View.GONE
            setOnClickListener { Pickers.openFile(activity, Uri.parse(e.ref), e.name) }
        }
    }

    private fun date(ms: Long): String {
        val locale = activity.resources.configuration.locales[0] ?: Locale.getDefault()
        val skeleton = if (DateFormat.is24HourFormat(activity)) "MMMdHm" else "MMMdhma"
        return SimpleDateFormat(DateFormat.getBestDateTimePattern(locale, skeleton), locale).format(Date(ms))
    }

    private companion object {
        const val PAGE = 40
    }
}

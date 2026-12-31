package com.stavholt.sende

import android.content.Context
import android.net.Uri
import com.stavholt.sende.core.History
import com.stavholt.sende.core.LineFile
import com.stavholt.sende.core.Paired
import com.stavholt.sende.core.PartJournal
import com.stavholt.sende.core.Visibility
import com.stavholt.sende.core.hex
import com.stavholt.sende.core.unhex
import java.io.File
import java.security.MessageDigest

/** What Sende remembers between uses. Everything stays on this phone. */
object Store {
    private var history: History? = null
    private var journal: PartJournal? = null

    @Synchronized
    fun history(ctx: Context): History = history ?: History(File(ctx.applicationContext.filesDir, "history.txt")).also { history = it }

    @Synchronized
    fun journal(ctx: Context): PartJournal = journal ?: PartJournal(File(ctx.applicationContext.filesDir, "parts.txt")).also { journal = it }

    private fun options(ctx: Context) = ctx.applicationContext.getSharedPreferences("options", Context.MODE_PRIVATE)

    /** A random name for this installation, so a computer recognises the phone. It says nothing about its owner. */
    @Synchronized
    fun deviceId(ctx: Context): String = options(ctx).getString("id", null)
        ?: java.util.UUID.randomUUID().toString().also { options(ctx).edit().putString("id", it).apply() }

    // ------------------------------------------------------------ this phone, and who may send to it

    /** What other devices call this phone: the person's own choice, or the name in Android's settings. */
    fun deviceName(ctx: Context): String = options(ctx).getString("name", null) ?: run {
        val n = try { android.provider.Settings.Global.getString(ctx.contentResolver, android.provider.Settings.Global.DEVICE_NAME) } catch (e: Exception) { null }
        if (!n.isNullOrBlank()) n.take(40) else android.os.Build.MODEL ?: "Android phone"
    }
    fun setDeviceName(ctx: Context, name: String) = options(ctx).edit().run { name.filter { it >= ' ' }.trim().take(40).let { if (it.isEmpty()) remove("name") else putString("name", it) } }.apply()

    const val EVERYONE_MS = 10 * 60 * 1000L

    /** "Everyone" always ends by itself. */
    fun visibility(ctx: Context): Visibility = when {
        everyoneUntil(ctx) > System.currentTimeMillis() -> Visibility.EVERYONE
        options(ctx).getBoolean("hidden", false) -> Visibility.HIDDEN
        else -> Visibility.MINE
    }
    /** Never more than ten minutes away, even if the clock was changed. */
    fun everyoneUntil(ctx: Context) = options(ctx).getLong("everyone", 0).let { if (it > System.currentTimeMillis() + EVERYONE_MS) 0 else it }
    fun setVisibility(ctx: Context, v: Visibility) = options(ctx).edit()
        .putLong("everyone", if (v == Visibility.EVERYONE) System.currentTimeMillis() + EVERYONE_MS else 0)
        .putBoolean("hidden", v == Visibility.HIDDEN).apply()

    fun senderPin(ctx: Context): String = options(ctx).getString("pin", null) ?: ""
    fun setSenderPin(ctx: Context, pin: String) = options(ctx).edit().putString("pin", pin).apply()

    fun autoAccept(ctx: Context) = options(ctx).getBoolean("auto", true)
    fun setAutoAccept(ctx: Context, on: Boolean) = options(ctx).edit().putBoolean("auto", on).apply()

    private fun pairedFile(ctx: Context) = LineFile(File(ctx.applicationContext.filesDir, "paired.txt"))
    @Volatile private var pairedNow: List<Paired>? = null

    /** My own devices. */
    fun paired(ctx: Context): List<Paired> = pairedNow ?: pairedFile(ctx).read().filter { it.size == 3 }.mapNotNull { (id, name, key) -> try { Paired(id, name, key.unhex()) } catch (e: Exception) { null } }.also { pairedNow = it }

    @Synchronized
    private fun savePaired(ctx: Context, list: List<Paired>) { pairedFile(ctx).write(list.map { listOf(it.id, it.name, it.key.hex()) }); pairedNow = list }
    fun pair(ctx: Context, id: String, name: String, key: ByteArray) = savePaired(ctx, (paired(ctx).filter { it.id != id } + Paired(id, name, key)).takeLast(30))
    fun unpair(ctx: Context, id: String) = savePaired(ctx, paired(ctx).filter { it.id != id })

    /** Received photos and videos go where the Gallery looks. */
    fun toGallery(ctx: Context) = options(ctx).getBoolean("gallery", true)
    fun setToGallery(ctx: Context, on: Boolean) = options(ctx).edit().putBoolean("gallery", on).apply()

    /** iPhone photos (HEIC) are saved as JPG, which every phone and computer can open. */
    fun toJpg(ctx: Context) = options(ctx).getBoolean("jpg", false)
    fun setToJpg(ctx: Context, on: Boolean) = options(ctx).edit().putBoolean("jpg", on).apply()

    // ------------------------------------------------------------ remembered computers

    private fun computersFile(ctx: Context) = LineFile(File(ctx.applicationContext.filesDir, "computers.txt"))

    /** Only a fingerprint of the key is kept, so the file itself can't be used to connect. */
    private fun fingerprint(key: String) = MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString("") { "%02x".format(it) }

    fun computers(ctx: Context): Int = computersFile(ctx).read().size

    fun isTrusted(ctx: Context, key: String): Boolean = fingerprint(key).let { f -> computersFile(ctx).read().any { it.firstOrNull() == f } }

    @Synchronized
    fun trust(ctx: Context, key: String, name: String) {
        val f = fingerprint(key)
        computersFile(ctx).run { write((read().filter { it.firstOrNull() != f } + listOf(listOf(f, name))).takeLast(20)) }
    }

    fun forgetComputers(ctx: Context) = computersFile(ctx).write(emptyList())

    // ------------------------------------------------------------ photos saved as JPG

    private fun convertedFile(ctx: Context) = LineFile(File(ctx.applicationContext.filesDir, "converted.txt"))

    /** So a HEIC photo that became a JPG isn't sent again. */
    fun wasConverted(ctx: Context, name: String, size: Long) = convertedFile(ctx).read().any { it == listOf(name, "$size") }

    @Synchronized
    fun converted(ctx: Context, name: String, size: Long) = convertedFile(ctx).run { write((read() + listOf(listOf(name, "$size"))).takeLast(5000)) }

    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("backup", Context.MODE_PRIVATE)

    /** The folder "Back up new photos" looks in, once chosen. */
    fun backupFolder(ctx: Context): Uri? = prefs(ctx).getString("folder", null)?.let(Uri::parse)
        ?.takeIf { u -> ctx.contentResolver.persistedUriPermissions.any { it.uri == u && it.isReadPermission } }

    fun setBackupFolder(ctx: Context, uri: Uri) = prefs(ctx).edit().putString("folder", uri.toString()).putLong("mark", 0).apply()

    /** Photos newer than this haven't been backed up yet. */
    fun backupMark(ctx: Context): Long = prefs(ctx).getLong("mark", 0)

    fun setBackupMark(ctx: Context, ms: Long) = prefs(ctx).edit().putLong("mark", ms).apply()
}

package dev.joknem.transmit

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.compose.runtime.*
import androidx.core.content.edit
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

private const val alias = "transmit-pairings"
private class Vault(private val context: Context) {
    private val prefs = context.getSharedPreferences("links", Context.MODE_PRIVATE)
    private val key: SecretKey by lazy {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.getKey(alias, null) as? SecretKey ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }
    @android.annotation.SuppressLint("UseKtx") // Check the commit result before reporting a successful pairing.
    fun save(items: List<Computer>) {
        val json = JSONArray()
        items.forEach { c -> json.put(JSONObject().put("id", c.id).put("name", c.name)
            .put("origin", c.origin).put("token", c.token).put("pairingId", c.pairingId)) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val bytes = cipher.iv + cipher.doFinal(json.toString().toByteArray())
        check(prefs.edit().putString("encrypted", Base64.encodeToString(bytes, Base64.NO_WRAP)).commit())
    }
    fun read(): List<Computer> {
        val bytes = Base64.decode(prefs.getString("encrypted", null) ?: return emptyList(), Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
        val array = JSONArray(String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8))
        return List(array.length()) {
            val item = array.getJSONObject(it)
            Computer(item.getString("id"), item.getString("name"), item.getString("origin"), item.getString("token"),
                item.getString("pairingId"))
        }
    }
}

data class Draft(val id: String, val name: String, val file: File, val size: Long,
                 val target: String = "", val uploadId: String = id) {
    // The relay only allows resuming a transfer from the original pairing.
    fun forPairing(pairing: String) = if (target == pairing) this
        else copy(target = pairing, uploadId = UUID.randomUUID().toString())
}
data class Progress(val label: String, val file: String, val bytes: Long, val total: Long)
data class DeviceState(val online: Boolean, val label: String, val recent: List<Pair<String, Boolean>>, val inbox: List<Incoming>)

@Suppress("DEPRECATION")
fun incoming(intent: Intent): List<Uri> {
    val uris = linkedSetOf<Uri>()
    when (intent.action) {
        Intent.ACTION_VIEW -> intent.data?.let { uris.add(it) }
        Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
            if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris.addAll(it) }
            } else intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris.add(it) }
            intent.clipData?.let { clip ->
                for (i in 0 until minOf(clip.itemCount, 101)) clip.getItemAt(i).uri?.let { uris.add(it) }
            }
            if (uris.isEmpty() && intent.data?.scheme == "content") intent.data?.let { uris.add(it) }
        }
    }
    return uris.toList()
}

class TransmitApp : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val vault by lazy { Vault(this) }
    private val prefs by lazy { getSharedPreferences("transmit", MODE_PRIVATE) }
    private val folder by lazy { File(noBackupFilesDir, "pending").apply { mkdirs() } }
    val devices = mutableStateListOf<Computer>()
    val statuses = mutableStateMapOf<String, DeviceState>()
    val drafts = mutableStateListOf<Draft>()
    var selected by mutableStateOf("")
    var message by mutableStateOf("")
    var importing by mutableIntStateOf(0)
    var progress by mutableStateOf<Progress?>(null)
    var pairing by mutableStateOf("")
    var pairName by mutableStateOf("")
    private var pairTask: Job? = null

    override fun onCreate() {
        super.onCreate()
        runCatching { devices.addAll(vault.read()) }.onFailure { message = "绑定信息无法读取，请重新扫码" }
        selected = prefs.getString("selected", null) ?: devices.firstOrNull()?.id.orEmpty()
        val array = JSONArray(prefs.getString("drafts", "[]"))
        for (i in 0 until array.length()) {
            val item = array.getJSONObject(i)
            val id = item.getString("id")
            val file = File(folder, id)
            if (file.isFile) drafts.add(Draft(id, item.getString("name"), file, file.length(),
                item.optString("target"), item.optString("uploadId", id)))
        }
        val known = drafts.map { it.id }.toSet()
        folder.listFiles()?.filterNot { it.name in known }?.forEach { it.delete() }
    }

    fun select(id: String) {
        selected = id
        prefs.edit { putString("selected", id) }
    }

    fun unbind(c: Computer) {
        try {
            vault.save(devices.filterNot { it.id == c.id })
        } catch (_: Exception) {
            message = "未能移除绑定，请检查本机存储后重试"
            return
        }
        devices.remove(c)
        statuses.remove(c.id)
        if (selected == c.id) select("")
    }

    fun cancelPair() {
        pairTask?.cancel()
        pairing = ""
    }

    fun bind(value: String) {
        val qr = PairCode.parse(value)
        if (qr == null) {
            message = "请扫描电脑「手机快传 → 云端」生成的二维码"
            return
        }
        cancelPair()
        pairTask = scope.launch {
            try {
                pairing = "连接中"
                pairName = qr.origin
                val initial = withContext(Dispatchers.IO) { Relay(qr.origin, qr.secret).pair() }
                val c = Computer(initial.getString("desktop"), initial.getString("name"), qr.origin, initial.getString("token"))
                pairName = c.name
                pairing = initial.getString("code")
                repeat(300) {
                    delay(1000)
                    val status = withContext(Dispatchers.IO) { Relay(c.origin, c.token).status() }
                    if (status.optString("phase") == "connected" && status.optString("desktop") == c.id) {
                        val updated = listOf(c) + devices.filterNot { it.id == c.id }
                        vault.save(updated)
                        devices.clear()
                        devices.addAll(updated)
                        select(c.id)
                        update(c.id, status)
                        message = "已绑定 " + c.name
                        return@launch
                    }
                }
                message = "确认码过期，请重新扫码"
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { message = (e as? RelayFailure)?.message ?: "未完成绑定，请检查网络并重新扫码" }
            finally { if (isActive) pairing = "" }
        }
    }

    private fun update(id: String, status: JSONObject) {
        val recent = status.optJSONArray("recent") ?: JSONArray()
        val inbox = status.optJSONArray("inbox") ?: JSONArray()
        statuses[id] = DeviceState(status.optBoolean("online"), status.optString("phoneLabel"),
            List(recent.length()) {
                val r = recent.getJSONObject(it)
                r.getString("name") to (r.getString("phase") == "received")
            }, List(inbox.length()) {
                val row = inbox.getJSONObject(it)
                Incoming(row.getString("id"), safeName(row.getString("name")), row.getLong("size"), row.getString("sha"))
            })
    }

    suspend fun refresh() = supervisorScope {
        devices.toList().forEach { c ->
            launch {
                try {
                    val status = withContext(Dispatchers.IO) { Relay(c.origin, c.token).status() }
                    if (c in devices) update(c.id, status)
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) {
                    if (c in devices) statuses.remove(c.id)
                    if (e is RelayFailure && e.status == 401 && c in devices) message = c.name + " 的绑定已失效，请移除后重新扫码"
                }
            }
        }
    }

    private fun persist() {
        val array = JSONArray()
        drafts.forEach { array.put(JSONObject().put("id", it.id).put("name", it.name)
            .put("target", it.target).put("uploadId", it.uploadId)) }
        prefs.edit { putString("drafts", array.toString()) }
    }

    fun remove(draft: Draft) {
        drafts.remove(draft)
        persist()
        draft.file.delete()
    }

    fun forTarget(c: Computer): List<Draft> {
        val result = drafts.map { it.forPairing(c.pairingId) }
        drafts.clear()
        drafts.addAll(result)
        persist()
        return result
    }

    fun importFiles(items: List<Uri>, text: String? = null) {
        if (items.isEmpty() && text.isNullOrBlank()) {
            message = "没有收到可读文件，请通过「选择文件」导入"
            return
        }
        if (items.size > 100 || (text?.length ?: 0) > 1000000) {
            message = "单次最多导入 100 个文件，请分批分享"
            return
        }
        importing++
        scope.launch {
            var added = 0
            try {
                for (uri in items.ifEmpty { listOf(null) }) {
                    val id = UUID.randomUUID().toString()
                    val file = File(folder, id)
                    try {
                        val draft = withContext(Dispatchers.IO) {
                            val name = if (uri == null) {
                                file.writeText(text.orEmpty())
                                "分享文本.txt"
                            } else copyUri(uri, file)
                            Draft(id, safeName(name), file, file.length())
                        }
                        drafts.add(draft)
                        persist()
                        added++
                    } catch (e: Exception) { file.delete() }
                }
                val count = maxOf(1, items.size)
                message = if (count == added) "已导入 $added 个文件，请确认接收电脑"
                    else "已导入 $added / $count，请检查读取权限、剩余空间和 2 GB 单文件限制"
            } finally { importing-- }
        }
    }

    private fun copyUri(uri: Uri, output: File): String {
        require(uri.scheme == "content" && uri.authority?.isNotEmpty() == true)
        val display = runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        }.getOrNull()
        val name = display ?: run {
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(contentResolver.getType(uri))
            "分享文件" + (ext?.let { ".$it" } ?: "")
        }
        val input = contentResolver.openInputStream(uri) ?: throw IOException()
        input.use {
            output.outputStream().use { dest ->
                val buffer = ByteArray(128 * 1024)
                var copied = 0L
                while (true) {
                    val count = input.read(buffer)
                    if (count == -1) break
                    copied += count
                    require(copied <= MAX_SIZE)
                    dest.write(buffer, 0, count)
                }
            }
        }
        return name
    }
}

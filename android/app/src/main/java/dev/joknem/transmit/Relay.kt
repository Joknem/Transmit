package dev.joknem.transmit

import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import org.json.JSONArray
import java.io.RandomAccessFile
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import java.util.UUID
import org.json.JSONObject

const val MAX_SIZE = 2L * 1024 * 1024 * 1024
private const val PART_SIZE = 4 * 1024 * 1024

class PairCode(val origin: String, val secret: String) {
    companion object {
        fun parse(value: String): PairCode? {
            val m = Regex("""https://([0-9]{1,3}(?:\.[0-9]{1,3}){3})/#([\w-]{43})""")
                .matchEntire(value.trim()) ?: return null
            if (m.groupValues[1].split('.').any { it.toInt() > 255 || it.toInt().toString() != it }) return null
            return PairCode("https://" + m.groupValues[1], m.groupValues[2])
        }
    }
}

data class Computer(val id: String, val name: String, val origin: String, val token: String,
                    val pairingId: String = UUID.randomUUID().toString()) {
    override fun toString() = name
}

class RelayFailure(val status: Int, message: String) : IOException(message)
data class Incoming(val id: String, val name: String, val size: Long, val sha: String)

class Relay(private val origin: String, private val token: String) {
    private fun request(route: String, json: JSONObject? = null, bytes: ByteArray? = null): JSONObject {
        val connection = URL(origin + route).openConnection() as HttpsURLConnection
        try {
            connection.connectTimeout = 15000
            connection.readTimeout = 120000
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.setRequestProperty("Authorization", "Bearer " + token)
            connection.setRequestProperty("User-Agent", "Transmit/0.8 (Android)")
            val body = bytes ?: json?.toString()?.toByteArray()
            if (body != null) {
                connection.requestMethod = if (bytes != null) "PUT" else "POST"
                connection.setRequestProperty("Content-Type", if (bytes != null) "application/octet-stream" else "application/json")
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            val status = connection.responseCode
            if (status !in 200..299) {
                connection.errorStream?.close()
                throw RelayFailure(status, when (status) {
                    401 -> "绑定已失效，请重新扫码"
                    403 -> "二维码已过期或已经使用"
                    409 -> "云端空间不足或任务已过期，请检查后重试"
                    413 -> "文件超过 2 GB"
                    429 -> "操作频繁，请稍后重试"
                    else -> "云端请求失败（$status）"
                })
            }
            return connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
        } finally { connection.disconnect() }
    }

    fun pair() = request("/pair", JSONObject())
    fun status() = request("/status")
    fun claim(item: Incoming) = request("/api/inbox/claim", JSONObject().put("ids", JSONArray().put(item.id)))

    fun download(item: Incoming, output: OutputStream, progress: (Long) -> Unit) {
        require(item.size in 0..MAX_SIZE)
        val ticket = request("/api/inbox/ticket", JSONObject().put("ids", JSONArray().put(item.id))).getString("ticket")
        require(Regex("[a-zA-Z0-9_-]{43}").matches(ticket))
        val conn = URL(origin + "/api/inbox/save/" + ticket).openConnection() as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 15000
            conn.readTimeout = 60000
            conn.useCaches = false
            check(conn.responseCode == 200)
            val digest = MessageDigest.getInstance("SHA-256")
            var total = 0L
            conn.inputStream.use { input ->
                val buffer = ByteArray(65536)
                while (true) {
                    val n = input.read(buffer)
                    if (n == -1) break
                    total += n
                    check(total <= item.size)
                    digest.update(buffer, 0, n)
                    output.write(buffer, 0, n)
                    progress(total)
                }
            }
            check(total == item.size && digest.digest().joinToString("") { "%02x".format(it) } == item.sha)
        } finally { conn.disconnect() }
    }

    fun upload(file: File, id: String, name: String, progress: (Long) -> Unit) {
        val size = file.length()
        require(file.isFile && size in 0..MAX_SIZE && UUID.fromString(id).toString() == id)
        val info = JSONObject().put("name", name).put("size", size).put("id", id)
        val start = request("/api/begin", info)
        when (start.getString("phase")) {
            "ready", "received" -> { progress(size); return }
            "uploading" -> Unit
            else -> throw IOException("投递状态异常")
        }
        var offset = start.getLong("offset")
        if (offset !in 0..size) throw IOException("云端进度异常")
        progress(offset)
        RandomAccessFile(file, "r").use { input ->
            input.seek(offset)
            while (offset < size) {
                val chunk = ByteArray(minOf(size - offset, PART_SIZE.toLong()).toInt())
                input.readFully(chunk)
                val next = request("/api/part/$id/$offset", bytes = chunk).getLong("offset")
                if (next != offset + chunk.size) throw IOException("进度校验失败")
                offset = next
                progress(offset)
            }
        }
        request("/api/finish/$id", JSONObject())
    }
}

fun safeName(input: String): String {
    val clean = input.replace(Regex("""[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]"""), "_")
        .trim { it.isWhitespace() || it == '.' }.ifEmpty { "文件" }
    val name = if (Regex("""(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)""").containsMatchIn(clean)) "_$clean" else clean
    if (name.toByteArray().size <= 230) return name
    val ext = name.substringAfterLast('.', "").takeIf { it.length in 1..15 }?.let { ".$it" }.orEmpty()
    return name.take(60).trimEnd { it.isHighSurrogate() } + ext
}

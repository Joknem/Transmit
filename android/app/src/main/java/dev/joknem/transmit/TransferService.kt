package dev.joknem.transmit

import android.app.*
import android.content.Intent
import android.content.ContentValues
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import android.content.pm.ServiceInfo
import android.os.IBinder
import kotlinx.coroutines.*
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean

class TransferService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val app get() = application as TransmitApp
    private val manager get() = getSystemService(NotificationManager::class.java)
    private val stop = AtomicBoolean(false)
    private var current: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        manager.createNotificationChannel(NotificationChannel("send", "文件投递", NotificationManager.IMPORTANCE_LOW))
    }

    private fun notification(text: String, percent: Int?): Notification {
        val launch = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, "send")
            .setSmallIcon(R.drawable.ic_transfer)
            .setContentIntent(launch)
            .setContentTitle("万事屋快传")
            .setContentText(text)
            .setOnlyAlertOnce(true)
            .setAutoCancel(percent == null)
            .setOngoing(percent != null)
            .apply {
                if (percent != null) {
                    setProgress(100, percent, false)
                    val cancel = PendingIntent.getService(this@TransferService, 1,
                        Intent(this@TransferService, TransferService::class.java).setAction(STOP),
                        PendingIntent.FLAG_IMMUTABLE)
                    addAction(Notification.Action.Builder(null, "停止", cancel).build())
                }
            }.build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            stop.set(true)
            app.message = "正在停止，当前分片完成后生效"
            if (current == null) stopSelf()
            return START_NOT_STICKY
        }
        if (current != null) return START_NOT_STICKY
        stop.set(false)
        startForeground(1, notification("准备传输", 0), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        val c = app.devices.find { it.id == intent?.getStringExtra("computer") }
        val incomingId = intent?.getStringExtra("incoming")
        val incoming = app.statuses[c?.id]?.inbox?.find { it.id == incomingId }
        val requested = intent?.getStringArrayListExtra("ids").orEmpty()
        if (c == null || (incoming == null && (requested.isEmpty() || requested != app.drafts.map { it.id }))) {
            app.message = "文件或设备发生变化，请重新确认"
            app.progress = null
            stopSelf()
            return START_NOT_STICKY
        }
        current = scope.launch {
            try {
                val relay = Relay(c.origin, c.token)
                if (incoming != null) {
                    app.message = saveDownload(incoming, relay)
                    val state = app.statuses[c.id]
                    if (state != null) app.statuses[c.id] = state.copy(inbox = state.inbox - incoming)
                    return@launch
                }
                val files = app.forTarget(c)
                files.forEachIndexed { index, file ->
                    val label = c.name + " · " + (index + 1) + "/" + files.size
                    for (attempt in 0..2) {
                        if (stop.get()) throw CancellationException()
                        try {
                            withContext(Dispatchers.IO) {
                                relay.upload(file.file, file.uploadId, file.name) { bytes ->
                                    if (stop.get()) throw CancellationException()
                                    ensureActive()
                                    val percent = (bytes * 100 / file.size.coerceAtLeast(1)).toInt()
                                    scope.launch {
                                        app.progress = Progress(label, file.name, bytes, file.size)
                                        manager.notify(1, notification(label + " · " + percent + "%", percent))
                                    }
                                }
                            }
                            break
                        } catch (e: IOException) {
                            if (attempt == 2 || (e is RelayFailure && e.status < 500 && e.status != 429)) throw e
                            app.message = "连接中断，正在重试…"
                            delay(1500L * (attempt + 1))
                        }
                    }
                    app.remove(file)
                }
                app.message = "已投递 " + files.size + " 个文件至 " + c.name
            } catch (e: CancellationException) {
                app.message = "传输已停止，未完成的文件可重试"
            } catch (e: Exception) {
                app.message = (e as? RelayFailure)?.message ?: "传输未完成，请检查文件、网络及剩余空间"
            } finally {
                app.progress = null
                stopForeground(STOP_FOREGROUND_REMOVE)
                manager.notify(2, notification(app.message, null))
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private suspend fun saveDownload(item: Incoming, relay: Relay): String = withContext(Dispatchers.IO) {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, item.name)
            put(MediaStore.Downloads.MIME_TYPE, MimeTypeMap.getSingleton()
                .getMimeTypeFromExtension(item.name.substringAfterLast('.').lowercase()) ?: "application/octet-stream")
            put(MediaStore.Downloads.RELATIVE_PATH, "Download/万事屋")
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw IOException()
        try {
            var last = -1
            checkNotNull(contentResolver.openOutputStream(uri)).use { out ->
                relay.download(item, out) { bytes ->
                    ensureActive()
                    if (stop.get()) throw CancellationException()
                    val percent = (bytes * 100 / item.size.coerceAtLeast(1)).toInt()
                    if (percent != last) {
                        last = percent
                        scope.launch {
                            app.progress = Progress("正在接收", item.name, bytes, item.size)
                            manager.notify(1, notification("正在接收 · " + percent + "%", percent))
                        }
                    }
                }
            }
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            check(contentResolver.update(uri, values, null, null) == 1)
        } catch (e: Exception) {
            contentResolver.delete(uri, null, null)
            throw e
        }
        try {
            relay.claim(item)
            "已保存至下载 / 万事屋"
        } catch (_: Exception) { "文件已保存，领取回执暂未送达" }
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        stop.set(true)
        scope.cancel()
        stopSelf()
    }

    override fun onDestroy() {
        stop.set(true)
        scope.cancel()
        super.onDestroy()
    }

    companion object { const val STOP = "dev.joknem.transmit.STOP" }
}

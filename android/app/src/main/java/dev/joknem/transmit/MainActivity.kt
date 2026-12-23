package dev.joknem.transmit

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.core.content.edit
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val app get() = application as TransmitApp
    private var receive by mutableStateOf(false)
    private val scanner = registerForActivityResult(ScanContract()) { result ->
        result.contents?.let { app.bind(it) }
    }
    private val picker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { items ->
        if (items.isNotEmpty()) app.importFiles(items)
    }
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        receive = savedInstanceState?.getBoolean("receive") == true
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) handle(intent)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) {
                    app.refresh()
                    delay(6500)
                }
            }
        }
        setContent {
            Home(app, receive, { receive = it },
                scan = {
                    scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                        .setPrompt("扫描电脑「手机快传 · 云端」二维码")
                        .setBeepEnabled(false).setOrientationLocked(false).setBarcodeImageEnabled(false))
                },
                pick = { picker.launch(arrayOf("*/*")) },
                start = ::transfer,
                stop = { startService(Intent(this, TransferService::class.java).setAction(TransferService.STOP)) })
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("receive", receive)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent) {
        if (intent.action !in listOf(Intent.ACTION_VIEW, Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)) return
        receive = false
        try {
            val uris = incoming(intent)
            val text = if (intent.action == Intent.ACTION_SEND && uris.isEmpty())
                intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() else null
            app.importFiles(uris, text)
        } catch (_: RuntimeException) {
            app.message = "读取分享内容失败，请在文件管理器中重新选择"
        }
    }

    private fun transfer(computer: Computer, item: Incoming?) {
        if (app.progress != null || app.importing > 0) return
        val service = Intent(this, TransferService::class.java).putExtra("computer", computer.id)
        if (item == null) service.putStringArrayListExtra("ids", ArrayList(app.drafts.map { it.id }))
        else service.putExtra("incoming", item.id)
        app.progress = Progress("准备传输", item?.name ?: computer.name, 0, 0)
        app.message = ""
        try {
            startForegroundService(service)
        } catch (_: RuntimeException) {
            app.progress = null
            app.message = "无法启动后台传输，请检查系统对应用的后台限制"
            return
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !getPreferences(MODE_PRIVATE).getBoolean("asked", false)) {
            getPreferences(MODE_PRIVATE).edit { putBoolean("asked", true) }
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}

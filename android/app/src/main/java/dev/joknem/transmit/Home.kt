package dev.joknem.transmit

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

private val ink = Color(0xFF252621)
private val blue = Color(0xFF345E88)
private val cream = Color(0xFFF8F6F0)
private val muted = Color(0xFF716D63)
private val line = Color(0xFFE4DED1)
private val red = Color(0xFFAC372F)
private val card = RoundedCornerShape(18.dp)

fun size(bytes: Long) = when {
    bytes >= 1L shl 30 -> String.format(Locale.ROOT, "%.2f GB", bytes / 1073741824.0)
    bytes >= 1L shl 20 -> String.format(Locale.ROOT, "%.1f MB", bytes / 1048576.0)
    bytes >= 1024 -> String.format(Locale.ROOT, "%.1f KB", bytes / 1024.0)
    else -> "$bytes B"
}

@Composable
private fun Heading(title: String, action: String = "", enabled: Boolean = true, onClick: () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().heightIn(min = 42.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), fontSize = 16.sp, fontWeight = FontWeight.Bold)
        if (action.isNotEmpty()) TextButton(enabled = enabled, onClick = onClick) { Text(action) }
    }
}

@Composable
private fun FileRow(name: String, caption: String, action: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().background(Color.White, card).padding(start = 14.dp, end = 6.dp)
        .heightIn(min = 68.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(40.dp).background(Color(0xFFEAF2F9), RoundedCornerShape(12.dp)),
            contentAlignment = Alignment.Center) {
            Text(name.substringAfterLast('.', "文").take(4).uppercase(), color = blue,
                fontSize = 11.sp, fontWeight = FontWeight.Bold)
        }
        Column(Modifier.weight(1f).padding(vertical = 10.dp)) {
            Text(name, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(caption, fontSize = 12.sp, color = muted)
        }
        action()
    }
}

@Composable
fun Home(app: TransmitApp, receive: Boolean, tab: (Boolean) -> Unit, scan: () -> Unit, pick: () -> Unit,
         start: (Computer, Incoming?) -> Unit, stop: () -> Unit) {
    val selected = app.devices.find { it.id == app.selected }
    val state = app.statuses[app.selected]
    val progress = app.progress
    val idle = progress == null && app.importing == 0
    var remove by remember { mutableStateOf<Computer?>(null) }
    var saving by remember { mutableStateOf<Incoming?>(null) }
    val drafts = app.drafts
    val total = drafts.sumOf { it.size }
    val pending = app.statuses.values.sumOf { it.inbox.size }
    val full = Modifier.fillMaxWidth()
    MaterialTheme(colorScheme = lightColorScheme(primary = blue, background = cream, surface = cream, onBackground = ink)) {
        Surface(Modifier.fillMaxSize(), color = cream, contentColor = ink) {
            Column(Modifier.safeDrawingPadding().padding(horizontal = 20.dp)) {
                Row(full.height(66.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("万事屋", fontWeight = FontWeight.Bold, fontSize = 26.sp, letterSpacing = 2.sp, fontFamily = FontFamily.Serif)
                    Text("万", Modifier.padding(start = 8.dp).border(1.dp, red, RoundedCornerShape(4.dp))
                        .padding(3.dp), fontSize = 12.sp, color = red)
                    Spacer(Modifier.weight(1f))
                    TextButton(enabled = idle, onClick = scan) {
                        Icon(Icons.Default.Add, null)
                        Text("扫码绑定")
                    }
                }
                Row(full.background(Color(0xFFEBE7DD), RoundedCornerShape(15.dp)).padding(4.dp)) {
                    listOf(false, true).forEach { inbox ->
                        val chosen = inbox == receive
                        Box(Modifier.weight(1f).clip(RoundedCornerShape(12.dp))
                            .background(if (chosen) Color.White else Color.Transparent)
                            .clickable { tab(inbox) }.height(44.dp), contentAlignment = Alignment.Center) {
                            Text(if (!inbox) "发送" else if (pending > 0) "接收 · $pending" else "接收",
                                color = if (chosen) blue else muted, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(7.dp),
                    contentPadding = PaddingValues(vertical = 10.dp)) {
                    item { Heading(if (receive) "来自电脑" else "发送到") }
                    if (app.devices.isEmpty()) item {
                        Column(full.background(Color(0xFFE5EFF7), card).padding(20.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("连接你的电脑", fontWeight = FontWeight.Bold, fontSize = 21.sp, color = blue)
                            Text("打开电脑端「互传 → 手机快传 → 云端」，扫描二维码，在电脑上核对确认码。", fontSize = 14.sp)
                            Button(onClick = scan, enabled = idle) { Text("扫描二维码") }
                        }
                    }
                    items(app.devices, key = { it.id }) { c ->
                        val device = app.statuses[c.id]
                        val active = selected == c
                        Row(full.clip(card).background(if (active) Color(0xFFE9F2F9) else Color.White)
                            .border(1.dp, if (active) Color(0xFF83A9CD) else line, card)
                            .clickable(enabled = idle) { app.select(c.id) }.padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(selected = active, onClick = null)
                            Column(Modifier.weight(1f).padding(horizontal = 10.dp, vertical = 4.dp)) {
                                Text(c.name, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(when {
                                    device == null -> "等待连接"
                                    receive -> device.inbox.size.toString() + " 个待领取"
                                    device.online -> "在线"
                                    else -> "离线 · 云端暂存"
                                }, color = if (device?.online == true) Color(0xFF13734A) else muted, fontSize = 12.sp)
                            }
                            IconButton(onClick = { remove = c }, enabled = idle) {
                                Icon(Icons.Default.MoreVert, "设备信息", tint = muted)
                            }
                        }
                    }
                    if (receive) {
                        item { Heading("收件箱") }
                        if (state?.inbox.isNullOrEmpty()) item { Text("暂无待领取文件", color = muted) }
                        items(state?.inbox.orEmpty(), key = { it.id }) { f ->
                            FileRow(f.name, size(f.size)) {
                                TextButton(onClick = { saving = f }, enabled = idle) { Text("保存") }
                            }
                        }
                        if (state != null) item { Text("本机在电脑上显示为 " + state.label, fontSize = 13.sp, color = blue) }
                    } else {
                        item { Heading("待发送 · " + drafts.size, "选择文件", idle, pick) }
                        if (drafts.isEmpty()) item {
                            Column(full.clip(card).background(Color.White).clickable(enabled = idle, onClick = pick)
                                .padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(9.dp)) {
                                Icon(Icons.Default.Add, null, Modifier.size(34.dp), tint = blue)
                                Text("添加照片或文件", color = blue, fontWeight = FontWeight.Bold)
                                Text("也可以在微信里点「用其他应用打开」，或从相册分享给万事屋快传。", color = muted, fontSize = 13.sp)
                            }
                        }
                        items(drafts, key = { it.id }) { d ->
                            FileRow(d.name, size(d.size)) {
                                IconButton(onClick = { app.remove(d) }, enabled = idle) { Icon(Icons.Default.Close, "移除文件") }
                            }
                        }
                        if (!state?.recent.isNullOrEmpty()) {
                            item { Heading("最近投递") }
                            items(state!!.recent) { (name, delivered) ->
                                FileRow(name, if (delivered) "电脑已领取" else "等待领取") {}
                            }
                        }
                    }
                }
                if (app.message.isNotBlank()) {
                    Row(full, verticalAlignment = Alignment.CenterVertically) {
                        Text(app.message, Modifier.weight(1f), color = blue, fontSize = 13.sp)
                        IconButton({ app.message = "" }) { Icon(Icons.Default.Close, "关闭提示", Modifier.size(17.dp), tint = muted) }
                    }
                }
                if (app.importing > 0) {
                    Text("正在导入，请保持页面打开…", color = blue, fontSize = 14.sp)
                    LinearProgressIndicator(full)
                } else if (progress != null) {
                    Row(full, verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(progress.label, fontWeight = FontWeight.Bold)
                            Text(progress.file, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        TextButton(onClick = stop) { Text("停止") }
                    }
                    LinearProgressIndicator(progress = { progress.bytes.toFloat() / progress.total.coerceAtLeast(1) }, modifier = full)
                    Text(size(progress.bytes) + " / " + size(progress.total), fontSize = 12.sp)
                } else if (!receive && drafts.isNotEmpty()) {
                    Button(onClick = { selected?.let { start(it, null) } }, modifier = full.height(54.dp),
                        shape = RoundedCornerShape(15.dp), enabled = selected != null) {
                        Icon(Icons.AutoMirrored.Filled.Send, null, Modifier.size(19.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(if (selected == null) "请选择电脑" else "发送 " + drafts.size + " 项至 " + selected.name + " · " + size(total),
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                Text("云端暂存 24 小时 · 服务器可读取文件 · 单文件 2 GB",
                    Modifier.align(Alignment.CenterHorizontally).padding(vertical = 12.dp), color = muted, fontSize = 11.sp)
            }
        }
        if (app.pairing.isNotEmpty()) AlertDialog(onDismissRequest = app::cancelPair,
            title = { Text("在电脑上确认绑定") },
            text = { Column {
                Text(app.pairName)
                Text(app.pairing, fontSize = 32.sp, fontWeight = FontWeight.Bold, color = blue,
                    modifier = Modifier.padding(vertical = 12.dp), letterSpacing = 4.sp)
                Text("请核对两端显示的数字，然后在电脑上点「允许绑定」。")
            } }, confirmButton = { TextButton(onClick = app::cancelPair) { Text("取消") } })
        remove?.let { c ->
            AlertDialog(onDismissRequest = { remove = null }, title = { Text(c.name) },
                text = { Text(c.origin + "\n" + app.statuses[c.id]?.label.orEmpty() +
                    "\n仅从本机移除后需重新扫码。要撤销授权，请同时在电脑端解绑。") },
                dismissButton = { TextButton({ remove = null }) { Text("返回") } },
                confirmButton = { TextButton({ app.unbind(c); remove = null }) { Text("从本机移除", color = red) } })
        }
        saving?.let { f ->
            AlertDialog(onDismissRequest = { saving = null }, title = { Text("保存并领取？") },
                text = { Text(f.name + "\n文件将保存到「下载 / 万事屋」，校验成功后删除云端副本。") },
                dismissButton = { TextButton({ saving = null }) { Text("取消") } },
                confirmButton = { TextButton({ selected?.let { start(it, f) }; saving = null }) { Text("保存并领取") } })
        }
    }
}

package com.terminator.panel

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import java.security.SecureRandom
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var store: DataStore
    private lateinit var sshManager: SshManager
    private lateinit var apiHandler: PanelApiHandler
    private lateinit var server: LocalHttpWsServer
    private lateinit var authToken: String
    private lateinit var webView: WebView
    private lateinit var rootContainer: FrameLayout

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSaveContent: String? = null
    private var pendingSftpPath: String? = null
    private var pendingSftpSession: String = "default"
    private var pendingSftpIsDir: Boolean = false
    private var pendingSftpArchiveCmd: String? = null

    private val openDocLauncher = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val cb = filePathCallback
        filePathCallback = null
        if (cb != null) {
            if (uri != null) cb.onReceiveValue(arrayOf(uri))
            else cb.onReceiveValue(null)
        }
    }

    private val createTextDocLauncher = registerForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        val content = pendingSaveContent
        pendingSaveContent = null
        if (uri != null && content != null) {
            thread(start = true, isDaemon = true) {
                try {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(content.toByteArray(Charsets.UTF_8))
                    }
                    runOnUiThread {
                        Toast.makeText(this, "Файл сохранён", Toast.LENGTH_SHORT).show()
                    }
                } catch (err: Exception) {
                    runOnUiThread {
                        Toast.makeText(this, "Ошибка сохранения: ${err.message}", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }
    }

    private val createSftpDocLauncher = registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val remotePath = pendingSftpPath
        val sessionId = pendingSftpSession
        val isDir = pendingSftpIsDir
        val archiveCmd = pendingSftpArchiveCmd
        pendingSftpPath = null
        pendingSftpIsDir = false
        pendingSftpArchiveCmd = null
        if (uri != null && !remotePath.isNullOrBlank()) {
            thread(start = true, isDaemon = true) {
                try {
                    if (isDir && !archiveCmd.isNullOrBlank()) {
                        val result = contentResolver.openOutputStream(uri)?.use { out ->
                            sshManager.execStreamToOutput(archiveCmd, out, sessionId)
                        }
                        if (result != null && result.first != 0) {
                            val errText = result.second.trim().ifBlank { "exit ${result.first}" }
                            runOnUiThread {
                                Toast.makeText(this, "Архив завершён с предупреждением: $errText", Toast.LENGTH_LONG).show()
                            }
                        } else {
                            runOnUiThread {
                                Toast.makeText(this, "Папка скачана", Toast.LENGTH_SHORT).show()
                            }
                        }
                    } else {
                        sshManager.withSftp(sessionId) { sftp ->
                            contentResolver.openOutputStream(uri)?.use { out ->
                                sftp.get(remotePath).use { inp ->
                                    inp.copyTo(out)
                                }
                            }
                        }
                        runOnUiThread {
                            Toast.makeText(this, "Файл скачан", Toast.LENGTH_SHORT).show()
                        }
                    }
                } catch (err: Exception) {
                    runOnUiThread {
                        Toast.makeText(this, "Ошибка SFTP: ${err.message}", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        applySystemBarsTheme("dark")

        val tokenBytes = ByteArray(32)
        SecureRandom().nextBytes(tokenBytes)
        authToken = tokenBytes.joinToString("") { "%02x".format(it) }

        store = DataStore(this)
        sshManager = SshManager(store)
        apiHandler = PanelApiHandler(store, sshManager)
        server = LocalHttpWsServer(assets, apiHandler, authToken) { path, query, ws ->
            val sessionId = query["sessionId"] ?: "default"
            when (path) {
                "/ws/ssh" -> {
                    val cols = query["cols"]?.toIntOrNull() ?: 80
                    val rows = query["rows"]?.toIntOrNull() ?: 24
                    val cmd = query["cmd"] ?: ""
                    sshManager.openShell(ws, sessionId, cols, rows, cmd)
                }
                "/ws/logs" -> {
                    val id = query["id"] ?: ""
                    sshManager.streamLogs(ws, id, sessionId)
                }
                else -> ws.close()
            }
        }

        val port = server.start()
        apiHandler.localPort = port
        store.recordLog("info", "server", "Android local server listening on 127.0.0.1:$port (v${PanelApiHandler.APP_VERSION})")

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#121316"))
        }
        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#121316"))
            isHorizontalScrollBarEnabled = false
            overScrollMode = WebView.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                useWideViewPort = true
                loadWithOverviewMode = false
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                cacheMode = WebSettings.LOAD_NO_CACHE
            }
            addJavascriptInterface(AndroidBridge(), "AndroidBridge")
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val url = request?.url?.toString() ?: return false
                    if (url.startsWith("http://127.0.0.1:") || url.startsWith("http://localhost:")) {
                        return false
                    }
                    openUrlInBrowser(url)
                    return true
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = filePathCallback
                    return try {
                        openDocLauncher.launch(arrayOf("application/json", "text/*", "*/*"))
                        true
                    } catch (_: Exception) {
                        this@MainActivity.filePathCallback = null
                        false
                    }
                }
            }
        }

        rootContainer.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "(function(){ return window.handleAndroidBack ? window.handleAndroidBack() : false; })()"
                ) { res ->
                    if (res != "true") {
                        finish()
                    }
                }
            }
        })

        webView.loadUrl("http://127.0.0.1:$port/")
    }

    private fun applySystemBarsTheme(theme: String) {
        val isLight = theme == "light"
        val topColor = when (theme) {
            "oled" -> Color.parseColor("#000000")
            "light" -> Color.parseColor("#F3F4F6")
            else -> Color.parseColor("#121316")
        }
        val navColor = when (theme) {
            "oled" -> Color.parseColor("#0A0B0E")
            "light" -> Color.parseColor("#FFFFFF")
            else -> Color.parseColor("#191B20")
        }
        window.statusBarColor = topColor
        window.navigationBarColor = navColor
        if (::rootContainer.isInitialized) {
            rootContainer.setBackgroundColor(topColor)
        }
        val ctrl = WindowInsetsControllerCompat(window, window.decorView)
        ctrl.isAppearanceLightStatusBars = isLight
        ctrl.isAppearanceLightNavigationBars = isLight
    }

    private fun openUrlInBrowser(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: Exception) {
            Toast.makeText(this, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show()
        }
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun getAuthToken(): String = authToken

        @JavascriptInterface
        fun copyToClipboard(text: String) {
            runOnUiThread {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("Terminator Panel", text))
            }
        }

        @JavascriptInterface
        fun saveTextFile(filename: String, content: String) {
            runOnUiThread {
                pendingSaveContent = content
                createTextDocLauncher.launch(filename.ifBlank { "export.txt" })
            }
        }

        @JavascriptInterface
        fun downloadSftp(remotePath: String, sessionId: String) {
            runOnUiThread {
                pendingSftpPath = remotePath
                pendingSftpSession = sessionId.ifBlank { "default" }
                pendingSftpIsDir = false
                pendingSftpArchiveCmd = null
                val name = remotePath.substringAfterLast('/').ifBlank { "file" }
                createSftpDocLauncher.launch(name)
            }
        }

        @JavascriptInterface
        fun downloadSftpDir(remotePath: String, sessionId: String) {
            val sid = sessionId.ifBlank { "default" }
            val cleanPath = remotePath.trim().let { if (it == "/") "/" else it.trimEnd('/').ifEmpty { "/" } }
            if (cleanPath.isEmpty() || cleanPath.contains('\u0000')) {
                runOnUiThread {
                    Toast.makeText(this@MainActivity, "Не указан путь к папке", Toast.LENGTH_SHORT).show()
                }
                return
            }
            thread(start = true, isDaemon = true) {
                try {
                    var archivePath = cleanPath
                    sshManager.withSftp(sid) { sftp ->
                        val attrs = sftp.stat(cleanPath)
                        if (!attrs.isDir) {
                            throw IllegalArgumentException("Указанный путь не является папкой")
                        }
                        val lattrs = sftp.lstat(cleanPath)
                        if (lattrs.isLink) {
                            val real = sftp.realpath(cleanPath).trim().let { if (it == "/") "/" else it.trimEnd('/').ifEmpty { "/" } }
                            if (real.isNotEmpty()) archivePath = real
                        }
                    }
                    val detectRes = sshManager.exec(
                        "if command -v python3 >/dev/null 2>&1; then echo pyzip; elif command -v zip >/dev/null 2>&1; then echo zip; elif command -v tar >/dev/null 2>&1; then echo tar; else echo none; fi",
                        5000,
                        sid
                    )
                    val tool = detectRes.stdout.trim().split(Regex("\\s+")).firstOrNull() ?: "none"
                    if (tool != "pyzip" && tool != "zip" && tool != "tar") {
                        throw IllegalStateException("На сервере не найдены утилиты python3, zip или tar")
                    }
                    val quote: (String) -> String = { s -> "'" + s.replace("'", "'\\''") + "'" }
                    val isRoot = archivePath == "/"
                    val parentDir = if (isRoot) "/" else archivePath.substringBeforeLast('/').ifEmpty { "/" }
                    val targetName = if (isRoot) "." else archivePath.substringAfterLast('/')
                    val displayName = (if (cleanPath == "/") "root" else cleanPath.substringAfterLast('/'))
                        .replace(Regex("[\\\\/]"), "_").ifBlank { "folder" }
                    val isZip = tool == "pyzip" || tool == "zip"
                    val filename = if (isZip) "$displayName.zip" else "$displayName.tar.gz"
                    val cmd = when (tool) {
                        "pyzip" -> "python3 -c ${quote(SFTP_PYZIP_SCRIPT)} ${quote(parentDir)} ${quote(targetName)}"
                        "zip" -> "LOC=\$(locale -a 2>/dev/null | grep -im1 -E \"^(c|en_us|ru_ru)\\.utf-?8\$\" || echo C.UTF-8); cd ${quote(parentDir)} && LC_ALL=\"\$LOC\" LANG=\"\$LOC\" zip -q -r - -- ${quote(targetName)}"
                        else -> "tar -czf - -C ${quote(parentDir)} -- ${quote(targetName)}"
                    }
                    runOnUiThread {
                        pendingSftpPath = cleanPath
                        pendingSftpSession = sid
                        pendingSftpIsDir = true
                        pendingSftpArchiveCmd = cmd
                        createSftpDocLauncher.launch(filename)
                    }
                } catch (err: Exception) {
                    runOnUiThread {
                        Toast.makeText(this@MainActivity, "Ошибка SFTP: ${err.message}", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }

        @JavascriptInterface
        fun openExternalUrl(url: String) {
            runOnUiThread { openUrlInBrowser(url) }
        }

        @JavascriptInterface
        fun setTheme(theme: String) {
            runOnUiThread { applySystemBarsTheme(theme) }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        try { server.stop() } catch (_: Exception) {}
        try { sshManager.disconnectAll() } catch (_: Exception) {}
        try { webView.destroy() } catch (_: Exception) {}
    }
}

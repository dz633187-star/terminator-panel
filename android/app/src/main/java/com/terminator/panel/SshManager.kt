package com.terminator.panel

import android.util.Base64
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.ChannelSftp
import com.jcraft.jsch.ChannelShell
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import com.jcraft.jsch.Session
import com.jcraft.jsch.UIKeyboardInteractive
import com.jcraft.jsch.UserInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class NotConnectedException : Exception("NOT_CONNECTED")
class HostKeyException(val code: String, val hostKey: JSONObject, message: String) : Exception(message)

data class ExecResult(
    val code: Int,
    val stdout: String,
    val stderr: String
)

class SshSessionState(val id: String) {
    @Volatile var session: Session? = null
    @Volatile var connected: Boolean = false
    @Volatile var connecting: Boolean = false
    @Volatile var lastError: String? = null
    @Volatile var host: String = ""
    @Volatile var primaryHost: String = ""
    @Volatile var host2: String = ""
    @Volatile var port: Int = 22
    @Volatile var username: String = ""
    @Volatile var staticInfo: JSONObject? = null
    @Volatile var prevCpuTotal: Long = 0L
    @Volatile var prevCpuIdle: Long = 0L
    @Volatile var hasPrevCpu: Boolean = false
    val connectLock = Any()
}

class SshManager(private val store: DataStore) {
    private val sessions = ConcurrentHashMap<String, SshSessionState>()
    private val flushExecutor = Executors.newScheduledThreadPool(2)

    fun getSession(sessionId: String = "default"): SshSessionState {
        val id = sessionId.ifBlank { "default" }
        return sessions.computeIfAbsent(id) { SshSessionState(it) }
    }

    fun getAllSessions(): List<SshSessionState> = sessions.values.toList()

    fun getAvailableKeys(): List<File> {
        val candidates = listOf("id_ed25519", "id_rsa", "id_ecdsa")
        return candidates.mapNotNull { name ->
            val f = File(store.sshDir, name)
            if (f.exists() && f.isFile) f else null
        }
    }

    fun getStatusJson(sessionId: String = "default"): JSONObject {
        val s = getSession(sessionId)
        val keysArr = JSONArray()
        for (k in getAvailableKeys()) keysArr.put(k.name)
        return JSONObject().apply {
            put("sessionId", s.id)
            put("connected", s.connected && (s.session?.isConnected == true))
            put("connecting", s.connecting)
            put("host", s.host)
            put("primaryHost", s.primaryHost.ifBlank { s.host })
            put("host2", s.host2)
            put("port", s.port)
            put("username", s.username)
            put("availableKeys", keysArr)
            put("lastError", s.lastError ?: JSONObject.NULL)
        }
    }

    fun disconnect(sessionId: String = "default") {
        val s = getSession(sessionId)
        try {
            s.session?.disconnect()
        } catch (_: Exception) {}
        s.session = null
        s.connected = false
        s.connecting = false
        s.staticInfo = null
        s.prevCpuTotal = 0L
        s.prevCpuIdle = 0L
        s.hasPrevCpu = false
    }

    fun disconnectAll() {
        for (id in sessions.keys.toList()) {
            disconnect(id)
        }
        try {
            flushExecutor.shutdownNow()
        } catch (_: Exception) {}
    }

    private fun tcpProbe(host: String, port: Int, timeoutMs: Int = 1800): Boolean {
        val cleanHost = host.trim()
        if (cleanHost.isEmpty()) return false
        return try {
            Socket().use { sock ->
                sock.connect(InetSocketAddress(cleanHost, port), timeoutMs)
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun resolveBestHost(primaryHost: String, secondaryHost: String, port: Int, timeoutMs: Int = 1800): String {
        val h1 = primaryHost.trim()
        val h2 = secondaryHost.trim()
        if (h1.isEmpty()) return h2
        if (h2.isEmpty() || h2 == h1) return h1

        val chosen = AtomicReference<String?>(null)
        val h1Done = AtomicBoolean(false)
        val h2Done = AtomicBoolean(false)
        val h1Ok = AtomicBoolean(false)
        val h2Ok = AtomicBoolean(false)
        val latch = CountDownLatch(1)

        thread(name = "ssh-probe-1") {
            val ok = tcpProbe(h1, port, timeoutMs)
            h1Ok.set(ok)
            h1Done.set(true)
            if (ok && chosen.compareAndSet(null, h1)) {
                latch.countDown()
            } else if (!ok && h2Done.get()) {
                chosen.compareAndSet(null, if (h2Ok.get()) h2 else h1)
                latch.countDown()
            }
        }

        thread(name = "ssh-probe-2") {
            val ok = tcpProbe(h2, port, timeoutMs)
            h2Ok.set(ok)
            h2Done.set(true)
            if (ok) {
                if (!h1Done.get()) {
                    try { Thread.sleep(60) } catch (_: InterruptedException) {}
                }
                if (!h1Ok.get()) {
                    chosen.compareAndSet(null, h2)
                    latch.countDown()
                }
            } else if (h1Done.get()) {
                chosen.compareAndSet(null, if (h1Ok.get()) h1 else h1)
                latch.countDown()
            }
        }

        try {
            latch.await((timeoutMs + 250).toLong(), TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {}
        return chosen.get() ?: h1
    }

    private fun nowIso(): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        return fmt.format(Date())
    }

    private fun parseHostKeyBytes(key: ByteArray): Triple<String, String, String> {
        var keyType = "unknown"
        if (key.size >= 4) {
            val len = ByteBuffer.wrap(key, 0, 4).int
            if (len in 1..64 && 4 + len <= key.size) {
                val cand = String(key, 4, len, Charsets.US_ASCII)
                if (Regex("^[a-zA-Z0-9._@-]+$").matches(cand)) {
                    keyType = cand
                }
            }
        }
        val sha = MessageDigest.getInstance("SHA-256").digest(key)
        val fp = "SHA256:" + Base64.encodeToString(sha, Base64.NO_WRAP).trimEnd('=')
        val b64 = Base64.encodeToString(key, Base64.NO_WRAP)
        return Triple(keyType, fp, b64)
    }

    fun listKnownHosts(): JSONArray {
        val known = store.readKnownHosts()
        val arr = JSONArray()
        val keys = known.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = known.optJSONObject(k) ?: continue
            arr.put(
                JSONObject()
                    .put("key", k)
                    .put("host", v.optString("host", k.substringBefore(':')))
                    .put("port", v.optInt("port", k.substringAfter(':', "22").toIntOrNull() ?: 22))
                    .put("keyType", v.optString("keyType", "unknown"))
                    .put("fingerprint", v.optString("fingerprint", ""))
                    .put("trustedAt", v.optString("trustedAt", ""))
            )
        }
        return arr
    }

    fun removeKnownHost(host: String, port: Int = 22): Boolean {
        val key = "${host.trim()}:$port"
        val known = store.readKnownHosts()
        val existed = known.has(key)
        if (existed) {
            known.remove(key)
            store.writeKnownHosts(known)
        }
        return existed
    }

    fun connect(
        sessionId: String = "default",
        host: String?,
        host2: String? = null,
        port: Int?,
        username: String?,
        password: String?,
        passphrase: String?,
        useKey: Boolean = true,
        forceReconnect: Boolean = false,
        trustHostKey: Boolean = false,
        replaceHostKey: Boolean = false,
        expectedFingerprint: String = ""
    ): JSONObject {
        val s = getSession(sessionId)
        synchronized(s.connectLock) {
            val targetPrimary = if (!host.isNullOrBlank()) host.trim() else s.primaryHost.ifBlank { s.host }
            val targetHost2 = when {
                host2 != null -> host2.trim()
                !host.isNullOrBlank() -> ""
                else -> s.host2
            }
            val targetPort = if (port != null && port > 0) port else s.port
            val targetUser = if (!username.isNullOrBlank()) username.trim() else s.username

            if (!forceReconnect && s.connected && s.session?.isConnected == true &&
                s.primaryHost.ifBlank { s.host } == targetPrimary &&
                s.host2 == targetHost2 &&
                s.port == targetPort &&
                s.username == targetUser
            ) {
                return getStatusJson(sessionId)
            }

            if (targetPrimary.isBlank() || targetUser.isBlank()) {
                s.lastError = "Укажите хост и пользователя"
                throw IllegalArgumentException(s.lastError)
            }

            val resolvedHost = resolveBestHost(targetPrimary, targetHost2, targetPort)

            disconnect(sessionId)

            s.primaryHost = targetPrimary
            s.host2 = targetHost2
            s.host = resolvedHost
            s.port = targetPort
            s.username = targetUser

            s.connecting = true
            s.lastError = null
            var pendingHostKeyEx: HostKeyException? = null

            try {
                val jsch = JSch()
                jsch.hostKeyRepository = object : HostKeyRepository {
                    override fun check(checkHost: String?, key: ByteArray?): Int {
                        if (key == null) return HostKeyRepository.NOT_INCLUDED
                        val (keyType, fingerprint, keyBase64) = parseHostKeyBytes(key)
                        val hostPortKey = "${s.host}:${s.port}"
                        val known = store.readKnownHosts()
                        val existing = known.optJSONObject(hostPortKey)
                        if (existing != null && existing.optString("fingerprint").isNotEmpty()) {
                            if (existing.optString("fingerprint") == fingerprint && existing.optString("keyBase64") == keyBase64) {
                                return HostKeyRepository.OK
                            }
                            if (trustHostKey && replaceHostKey && expectedFingerprint == fingerprint) {
                                known.put(
                                    hostPortKey,
                                    JSONObject()
                                        .put("host", s.host)
                                        .put("port", s.port)
                                        .put("keyType", keyType)
                                        .put("fingerprint", fingerprint)
                                        .put("keyBase64", keyBase64)
                                        .put("trustedAt", nowIso())
                                )
                                store.writeKnownHosts(known)
                                return HostKeyRepository.OK
                            }
                            val msg = "ВНИМАНИЕ: Отпечаток SSH-ключа сервера ИЗМЕНИЛСЯ! Подключение заблокировано до проверки."
                            pendingHostKeyEx = HostKeyException(
                                "HOST_KEY_MISMATCH",
                                JSONObject()
                                    .put("code", "HOST_KEY_MISMATCH")
                                    .put("host", s.host)
                                    .put("port", s.port)
                                    .put("keyType", keyType)
                                    .put("fingerprint", fingerprint)
                                    .put("oldKeyType", existing.optString("keyType", "unknown"))
                                    .put("oldFingerprint", existing.optString("fingerprint", ""))
                                    .put("oldTrustedAt", existing.optString("trustedAt", ""))
                                    .put("message", msg),
                                msg
                            )
                            return HostKeyRepository.CHANGED
                        }

                        if (trustHostKey && expectedFingerprint == fingerprint) {
                            known.put(
                                hostPortKey,
                                JSONObject()
                                    .put("host", s.host)
                                    .put("port", s.port)
                                    .put("keyType", keyType)
                                    .put("fingerprint", fingerprint)
                                    .put("keyBase64", keyBase64)
                                    .put("trustedAt", nowIso())
                            )
                            store.writeKnownHosts(known)
                            return HostKeyRepository.OK
                        }

                        val msg = "Неизвестный SSH-ключ сервера. Подтвердите отпечаток перед первым подключением."
                        pendingHostKeyEx = HostKeyException(
                            "HOST_KEY_UNTRUSTED",
                            JSONObject()
                                .put("code", "HOST_KEY_UNTRUSTED")
                                .put("host", s.host)
                                .put("port", s.port)
                                .put("keyType", keyType)
                                .put("fingerprint", fingerprint)
                                .put("message", msg),
                            msg
                        )
                        return HostKeyRepository.NOT_INCLUDED
                    }

                    override fun add(hostkey: HostKey?, ui: UserInfo?) {}
                    override fun remove(h: String?, type: String?) {}
                    override fun remove(h: String?, type: String?, key: ByteArray?) {}
                    override fun getKnownHostsRepositoryID(): String = "terminator-panel-known-hosts"
                    override fun getHostKey(): Array<HostKey> = emptyArray()
                    override fun getHostKey(h: String?, type: String?): Array<HostKey> = emptyArray()
                }
                val keys = getAvailableKeys()
                if (useKey && keys.isNotEmpty()) {
                    val keyPath = keys[0].absolutePath
                    if (!passphrase.isNullOrEmpty()) {
                        jsch.addIdentity(keyPath, passphrase)
                    } else {
                        jsch.addIdentity(keyPath)
                    }
                }

                val jschSession = jsch.getSession(s.username, s.host, s.port)
                jschSession.setConfig("StrictHostKeyChecking", "yes")
                if (useKey && keys.isNotEmpty()) {
                    jschSession.setConfig("PreferredAuthentications", "publickey,keyboard-interactive,password")
                } else {
                    jschSession.setConfig("PreferredAuthentications", "password,keyboard-interactive,publickey")
                }

                if (!password.isNullOrEmpty()) {
                    jschSession.setPassword(password)
                }

                jschSession.userInfo = object : UserInfo, UIKeyboardInteractive {
                    override fun getPassphrase(): String? = passphrase
                    override fun getPassword(): String? = password
                    override fun promptPassword(message: String?): Boolean = !password.isNullOrEmpty()
                    override fun promptPassphrase(message: String?): Boolean = !passphrase.isNullOrEmpty()
                    override fun promptYesNo(message: String?): Boolean = false
                    override fun showMessage(message: String?) {}
                    override fun promptKeyboardInteractive(
                        destination: String?,
                        name: String?,
                        instruction: String?,
                        prompt: Array<out String>?,
                        echo: BooleanArray?
                    ): Array<String>? {
                        if (prompt == null || password.isNullOrEmpty()) return emptyArray()
                        return Array(prompt.size) { password }
                    }
                }

                jschSession.setServerAliveInterval(15000)
                jschSession.setServerAliveCountMax(4)
                jschSession.connect(15000)

                s.session = jschSession
                s.connected = true
                s.connecting = false
                s.lastError = null
                return getStatusJson(sessionId)
            } catch (err: Exception) {
                s.connected = false
                s.connecting = false
                s.session = null
                val hk = pendingHostKeyEx
                if (hk != null) {
                    s.lastError = hk.message
                    throw hk
                }
                s.lastError = err.message ?: "SSH connection error"
                throw err
            }
        }
    }

    @Synchronized
    fun ensureLocalKeyPair(): Pair<File, String> {
        if (!store.sshDir.exists()) store.sshDir.mkdirs()
        val existing = getAvailableKeys()
        if (existing.isNotEmpty()) {
            val pub = File(existing[0].absolutePath + ".pub")
            if (pub.exists()) {
                return existing[0] to pub.readText(Charsets.UTF_8).trim()
            }
        }
        val privFile = File(store.sshDir, "id_ed25519")
        val pubFile = File(store.sshDir, "id_ed25519.pub")
        val jsch = JSch()
        val keyPair = KeyPair.genKeyPair(jsch, KeyPair.ED25519)
        keyPair.writePrivateKey(privFile.absolutePath)
        keyPair.writePublicKey(pubFile.absolutePath, "terminator-panel-android")
        keyPair.dispose()
        return privFile to pubFile.readText(Charsets.UTF_8).trim()
    }

    fun installPublicKey(
        sessionId: String = "default",
        host: String?,
        host2: String? = null,
        port: Int?,
        username: String?,
        password: String?,
        trustHostKey: Boolean = false,
        replaceHostKey: Boolean = false,
        expectedFingerprint: String = ""
    ): JSONObject {
        val s = getSession(sessionId)
        val (_, pubKey) = ensureLocalKeyPair()
        if (!s.connected || s.session?.isConnected != true) {
            if (password.isNullOrEmpty()) {
                throw IllegalArgumentException("Для установки ключа введите пароль SSH")
            }
            connect(
                sessionId = sessionId,
                host = host,
                host2 = host2,
                port = port,
                username = username,
                password = password,
                passphrase = null,
                useKey = false,
                trustHostKey = trustHostKey,
                replaceHostKey = replaceHostKey,
                expectedFingerprint = expectedFingerprint
            )
        }
        val safePub = pubKey.replace("'", "'\\''")
        val cmd = listOf(
            "mkdir -p ~/.ssh",
            "chmod 700 ~/.ssh",
            "touch ~/.ssh/authorized_keys",
            "chmod 600 ~/.ssh/authorized_keys",
            "grep -qxF '$safePub' ~/.ssh/authorized_keys || echo '$safePub' >> ~/.ssh/authorized_keys"
        ).joinToString(" && ")

        val res = exec(cmd, 10000, sessionId)
        if (res.code != 0) {
            throw RuntimeException(res.stderr.ifBlank { "Не удалось записать ключ в authorized_keys" })
        }
        return getStatusJson(sessionId)
    }

    fun exec(command: String, timeoutMs: Long = 15000L, sessionId: String = "default"): ExecResult {
        val s = getSession(sessionId)
        val sess = s.session
        if (!s.connected || sess == null || !sess.isConnected) {
            s.connected = false
            throw NotConnectedException()
        }

        val channel = sess.openChannel("exec") as ChannelExec
        channel.setCommand(command)
        channel.inputStream = null

        val stdoutStream = channel.inputStream
        val stderrStream = channel.errStream
        channel.connect(8000)

        val outBuf = ByteArrayOutputStream()
        val errBuf = ByteArrayOutputStream()

        val tOut = thread(start = true, isDaemon = true) {
            try {
                val buf = ByteArray(8192)
                while (true) {
                    val n = stdoutStream.read(buf)
                    if (n <= 0) break
                    outBuf.write(buf, 0, n)
                }
            } catch (_: Exception) {}
        }
        val tErr = thread(start = true, isDaemon = true) {
            try {
                val buf = ByteArray(4096)
                while (true) {
                    val n = stderrStream.read(buf)
                    if (n <= 0) break
                    errBuf.write(buf, 0, n)
                }
            } catch (_: Exception) {}
        }

        val deadline = System.currentTimeMillis() + timeoutMs
        while (!channel.isClosed) {
            if (System.currentTimeMillis() > deadline) {
                try { channel.disconnect() } catch (_: Exception) {}
                throw RuntimeException("SSH command timed out")
            }
            Thread.sleep(25)
        }

        tOut.join(1000)
        tErr.join(1000)
        val exitCode = channel.exitStatus
        try { channel.disconnect() } catch (_: Exception) {}

        return ExecResult(
            code = exitCode,
            stdout = outBuf.toString(Charsets.UTF_8.name()),
            stderr = errBuf.toString(Charsets.UTF_8.name())
        )
    }

    fun execStreamToOutput(
        command: String,
        output: OutputStream,
        sessionId: String = "default",
        timeoutMs: Long = 300_000L
    ): Pair<Int, String> {
        val s = getSession(sessionId)
        val sess = s.session
        if (!s.connected || sess == null || !sess.isConnected) {
            s.connected = false
            throw NotConnectedException()
        }
        val channel = sess.openChannel("exec") as ChannelExec
        channel.setCommand(command)
        channel.inputStream = null
        val stdoutStream: InputStream = channel.inputStream
        val stderrStream: InputStream = channel.errStream
        val errBuf = ByteArrayOutputStream()
        channel.connect(10_000)

        val tErr = thread(start = true, isDaemon = true) {
            try {
                val buf = ByteArray(4096)
                while (true) {
                    val n = stderrStream.read(buf)
                    if (n <= 0) break
                    if (errBuf.size() < 2048) {
                        val remain = 2048 - errBuf.size()
                        errBuf.write(buf, 0, minOf(n, remain))
                    }
                }
            } catch (_: Exception) {}
        }

        val deadline = System.currentTimeMillis() + timeoutMs
        val buf = ByteArray(16 * 1024)
        return try {
            while (true) {
                if (System.currentTimeMillis() > deadline) {
                    throw RuntimeException("SSH command timed out")
                }
                val n = stdoutStream.read(buf)
                if (n < 0) break
                if (n > 0) {
                    output.write(buf, 0, n)
                }
            }
            output.flush()
            while (!channel.isClosed) {
                if (System.currentTimeMillis() > deadline) {
                    throw RuntimeException("SSH command timed out")
                }
                Thread.sleep(20)
            }
            tErr.join(1000)
            Pair(channel.exitStatus, errBuf.toString(Charsets.UTF_8.name()))
        } finally {
            try { channel.disconnect() } catch (_: Exception) {}
        }
    }

    fun <T> withSftp(sessionId: String = "default", block: (ChannelSftp) -> T): T {
        val s = getSession(sessionId)
        val sess = s.session
        if (!s.connected || sess == null || !sess.isConnected) {
            s.connected = false
            throw NotConnectedException()
        }
        val sftp = sess.openChannel("sftp") as ChannelSftp
        sftp.connect(8000)
        return try {
            block(sftp)
        } finally {
            try { sftp.disconnect() } catch (_: Exception) {}
        }
    }

    fun streamLogs(ws: WsConnection, containerId: String, sessionId: String = "default") {
        val s = getSession(sessionId)
        val sess = s.session
        if (!s.connected || sess == null || !sess.isConnected) {
            ws.sendText(JSONObject().put("type", "error").put("message", "Нет активного SSH подключения").toString())
            ws.close()
            return
        }
        val safeId = containerId.replace(Regex("[^a-zA-Z0-9_.-]"), "")
        if (safeId.isBlank()) {
            ws.sendText(JSONObject().put("type", "error").put("message", "Неверный ID контейнера").toString())
            ws.close()
            return
        }

        try {
            val channel = sess.openChannel("exec") as ChannelExec
            channel.setCommand("docker logs -f --tail 120 --timestamps $safeId 2>&1")
            val stream = channel.inputStream
            channel.connect(8000)

            ws.onClose = {
                try { channel.disconnect() } catch (_: Exception) {}
            }

            thread(start = true, isDaemon = true) {
                try {
                    val buf = ByteArray(8192)
                    while (!ws.isClosed) {
                        val n = stream.read(buf)
                        if (n < 0) break
                        if (n > 0) {
                            val chunk = String(buf, 0, n, Charsets.UTF_8)
                            ws.sendText(JSONObject().put("type", "data").put("data", chunk).toString())
                        }
                    }
                } catch (_: Exception) {
                } finally {
                    try { channel.disconnect() } catch (_: Exception) {}
                    if (!ws.isClosed) {
                        ws.sendText(JSONObject().put("type", "exit").toString())
                        ws.close()
                    }
                }
            }
        } catch (err: Exception) {
            ws.sendText(JSONObject().put("type", "error").put("message", err.message ?: "Logs error").toString())
            ws.close()
        }
    }

    fun openShell(
        ws: WsConnection,
        sessionId: String = "default",
        cols: Int = 80,
        rows: Int = 24,
        initialCommand: String = ""
    ) {
        val s = getSession(sessionId)
        val sess = s.session
        if (!s.connected || sess == null || !sess.isConnected) {
            ws.sendText(JSONObject().put("type", "error").put("message", "Нет активного SSH подключения").toString())
            ws.close()
            return
        }

        try {
            val channel = sess.openChannel("shell") as ChannelShell
            channel.setPty(true)
            channel.setPtyType("xterm-256color")
            channel.setPtySize(cols.coerceAtLeast(20), rows.coerceAtLeast(10), 0, 0)

            val shellOut: InputStream = channel.inputStream
            val shellIn: OutputStream = channel.outputStream
            channel.connect(8000)

            ws.sendText(JSONObject().put("type", "ready").toString())
            if (initialCommand.isNotBlank()) {
                shellIn.write((initialCommand + "\n").toByteArray(Charsets.UTF_8))
                shellIn.flush()
            }

            val batchLock = Any()
            val batchBuf = ByteArrayOutputStream()
            var flushTask: ScheduledFuture<*>? = null

            fun flushNow() {
                val payload: ByteArray
                synchronized(batchLock) {
                    flushTask?.cancel(false)
                    flushTask = null
                    if (batchBuf.size() == 0) return
                    payload = batchBuf.toByteArray()
                    batchBuf.reset()
                }
                if (!ws.isClosed) {
                    ws.sendBinary(payload)
                }
            }

            fun enqueue(bytes: ByteArray, len: Int) {
                var shouldFlushImmediate = false
                synchronized(batchLock) {
                    batchBuf.write(bytes, 0, len)
                    if (batchBuf.size() >= 16384) {
                        shouldFlushImmediate = true
                    } else if (flushTask == null) {
                        flushTask = flushExecutor.schedule({ flushNow() }, 8, TimeUnit.MILLISECONDS)
                    }
                }
                if (shouldFlushImmediate) flushNow()
            }

            ws.onTextMessage = { text ->
                try {
                    val obj = JSONObject(text)
                    val type = obj.optString("type")
                    if (type == "input") {
                        val data = obj.optString("data")
                        synchronized(shellIn) {
                            shellIn.write(data.toByteArray(Charsets.UTF_8))
                            shellIn.flush()
                        }
                    } else if (type == "resize") {
                        val c = obj.optInt("cols", 80).coerceAtLeast(20)
                        val r = obj.optInt("rows", 24).coerceAtLeast(10)
                        channel.setPtySize(c, r, 0, 0)
                    }
                } catch (_: Exception) {}
            }

            ws.onBinaryMessage = { data ->
                try {
                    synchronized(shellIn) {
                        shellIn.write(data)
                        shellIn.flush()
                    }
                } catch (_: Exception) {}
            }

            ws.onClose = {
                synchronized(batchLock) {
                    flushTask?.cancel(false)
                    flushTask = null
                }
                try { channel.disconnect() } catch (_: Exception) {}
            }

            thread(start = true, isDaemon = true) {
                try {
                    val buf = ByteArray(8192)
                    while (!ws.isClosed) {
                        val n = shellOut.read(buf)
                        if (n < 0) break
                        if (n > 0) enqueue(buf, n)
                    }
                } catch (_: Exception) {
                } finally {
                    flushNow()
                    try { channel.disconnect() } catch (_: Exception) {}
                    if (!ws.isClosed) {
                        ws.sendText(JSONObject().put("type", "exit").toString())
                        ws.close()
                    }
                }
            }
        } catch (err: Exception) {
            ws.sendText(JSONObject().put("type", "error").put("message", err.message ?: "Shell error").toString())
            ws.close()
        }
    }
}

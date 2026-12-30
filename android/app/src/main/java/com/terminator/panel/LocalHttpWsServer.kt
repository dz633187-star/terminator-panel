package com.terminator.panel

import android.content.res.AssetManager
import android.util.Base64
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.Executors

data class HttpRequest(
    val method: String,
    val path: String,
    val query: Map<String, String>,
    val headers: Map<String, String>,
    val body: ByteArray
) {
    fun bodyText(): String = String(body, Charsets.UTF_8)
}

data class HttpResponse(
    val status: Int = 200,
    val contentType: String = "application/json; charset=utf-8",
    val body: ByteArray = ByteArray(0),
    val extraHeaders: Map<String, String> = emptyMap()
) {
    companion object {
        fun json(status: Int, jsonText: String): HttpResponse =
            HttpResponse(status, "application/json; charset=utf-8", jsonText.toByteArray(Charsets.UTF_8))

        fun bytes(status: Int, contentType: String, data: ByteArray, extraHeaders: Map<String, String> = emptyMap()): HttpResponse =
            HttpResponse(status, contentType, data, extraHeaders)
    }
}

class WsConnection(
    private val socket: Socket,
    private val input: InputStream,
    private val output: OutputStream
) {
    private val writeLock = Any()
    @Volatile var isClosed: Boolean = false
        private set

    @Volatile var onTextMessage: ((String) -> Unit)? = null
    @Volatile var onBinaryMessage: ((ByteArray) -> Unit)? = null
    @Volatile var onClose: (() -> Unit)? = null

    fun sendText(text: String) {
        sendFrame(0x1, text.toByteArray(Charsets.UTF_8))
    }

    fun sendBinary(data: ByteArray) {
        sendFrame(0x2, data)
    }

    fun sendPong(payload: ByteArray) {
        sendFrame(0xA, payload)
    }

    fun sendFrame(opcode: Int, payload: ByteArray) {
        if (isClosed) return
        synchronized(writeLock) {
            if (isClosed) return
            try {
                val len = payload.size
                val header = ByteArrayOutputStream(10)
                header.write(0x80 or (opcode and 0x0F))
                when {
                    len <= 125 -> header.write(len)
                    len <= 65535 -> {
                        header.write(126)
                        header.write((len ushr 8) and 0xFF)
                        header.write(len and 0xFF)
                    }
                    else -> {
                        header.write(127)
                        val l = len.toLong()
                        for (shift in 56 downTo 0 step 8) {
                            header.write(((l ushr shift) and 0xFFL).toInt())
                        }
                    }
                }
                output.write(header.toByteArray())
                if (len > 0) output.write(payload)
                output.flush()
            } catch (_: Exception) {
                close()
            }
        }
    }

    fun readLoop() {
        val fragBuf = ByteArrayOutputStream()
        var fragOpcode = -1
        try {
            while (!isClosed) {
                val b0 = input.read()
                if (b0 < 0) break
                val b1 = input.read()
                if (b1 < 0) break

                val fin = (b0 and 0x80) != 0
                val opcode = b0 and 0x0F
                val masked = (b1 and 0x80) != 0
                var len = (b1 and 0x7F).toLong()
                if (len == 126L) {
                    val h = readExact(2)
                    len = (((h[0].toInt() and 0xFF) shl 8) or (h[1].toInt() and 0xFF)).toLong()
                } else if (len == 127L) {
                    val h = readExact(8)
                    var v = 0L
                    for (i in 0 until 8) {
                        v = (v shl 8) or (h[i].toInt() and 0xFF).toLong()
                    }
                    len = v
                }

                if (len < 0 || len > 8L * 1024 * 1024) break
                val mask = if (masked) readExact(4) else null
                val payload = if (len > 0) readExact(len.toInt()) else ByteArray(0)
                if (mask != null) {
                    for (i in payload.indices) {
                        payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
                    }
                }

                when (opcode) {
                    0x8 -> {
                        try { sendFrame(0x8, ByteArray(0)) } catch (_: Exception) {}
                        break
                    }
                    0x9 -> sendPong(payload)
                    0xA -> {}
                    0x1, 0x2 -> {
                        if (fin) {
                            if (opcode == 0x1) onTextMessage?.invoke(String(payload, Charsets.UTF_8))
                            else onBinaryMessage?.invoke(payload)
                        } else {
                            fragOpcode = opcode
                            fragBuf.reset()
                            fragBuf.write(payload)
                        }
                    }
                    0x0 -> {
                        if (fragOpcode != -1) {
                            fragBuf.write(payload)
                            if (fin) {
                                val full = fragBuf.toByteArray()
                                val op = fragOpcode
                                fragOpcode = -1
                                fragBuf.reset()
                                if (op == 0x1) onTextMessage?.invoke(String(full, Charsets.UTF_8))
                                else onBinaryMessage?.invoke(full)
                            }
                        }
                    }
                }
            }
        } catch (_: Exception) {
        } finally {
            close()
        }
    }

    private fun readExact(n: Int): ByteArray {
        val out = ByteArray(n)
        var off = 0
        while (off < n) {
            val r = input.read(out, off, n - off)
            if (r <= 0) throw EOFException("Unexpected EOF")
            off += r
        }
        return out
    }

    fun close() {
        if (isClosed) return
        isClosed = true
        try { onClose?.invoke() } catch (_: Exception) {}
        try { socket.close() } catch (_: Exception) {}
    }
}

class LocalHttpWsServer(
    private val assets: AssetManager,
    private val apiHandler: PanelApiHandler,
    private val authToken: String,
    private val wsHandler: (String, Map<String, String>, WsConnection) -> Unit
) {
    private var serverSocket: ServerSocket? = null
    private val executor = Executors.newCachedThreadPool()
    @Volatile private var running = false

    var port: Int = 0
        private set

    private fun isAllowedHost(hostHeader: String?): Boolean {
        val raw = hostHeader?.trim()?.lowercase(Locale.US) ?: return false
        if (raw.isEmpty()) return false
        return raw == "127.0.0.1:$port" || raw == "localhost:$port"
    }

    private fun isAllowedOrigin(originHeader: String?): Boolean {
        val raw = originHeader?.trim()?.lowercase(Locale.US) ?: return true
        if (raw.isEmpty()) return true
        return raw == "http://127.0.0.1:$port" || raw == "http://localhost:$port"
    }

    private fun isValidToken(candidate: String?): Boolean {
        if (candidate.isNullOrEmpty() || authToken.isEmpty()) return false
        return MessageDigest.isEqual(
            candidate.toByteArray(Charsets.UTF_8),
            authToken.toByteArray(Charsets.UTF_8)
        )
    }

    private fun extractBearerOrHeaderToken(headers: Map<String, String>): String {
        val h = headers["x-panel-token"]
        if (!h.isNullOrBlank()) return h.trim()
        val auth = headers["authorization"]
        if (!auth.isNullOrBlank() && auth.lowercase(Locale.US).startsWith("bearer ")) {
            return auth.substring(7).trim()
        }
        return ""
    }

    fun start(): Int {
        val ss = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        port = ss.localPort
        running = true

        executor.execute {
            while (running) {
                try {
                    val client = ss.accept()
                    executor.execute { handleClient(client) }
                } catch (_: Exception) {
                    if (!running) break
                }
            }
        }
        return port
    }

    fun stop() {
        running = false
        try { serverSocket?.close() } catch (_: Exception) {}
        try { executor.shutdownNow() } catch (_: Exception) {}
    }

    private fun handleClient(socket: Socket) {
        try {
            socket.tcpNoDelay = true
            val input = BufferedInputStream(socket.getInputStream(), 16384)
            val output = socket.getOutputStream()

            val requestLine = readAsciiLine(input) ?: run {
                socket.close()
                return
            }
            val parts = requestLine.split(" ")
            if (parts.size < 2) {
                socket.close()
                return
            }
            val method = parts[0].uppercase(Locale.US)
            val rawTarget = parts[1]

            val headers = HashMap<String, String>()
            while (true) {
                val line = readAsciiLine(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val k = line.substring(0, colon).trim().lowercase(Locale.US)
                    val v = line.substring(colon + 1).trim()
                    headers[k] = v
                }
            }

            val qIdx = rawTarget.indexOf('?')
            val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
            val queryStr = if (qIdx >= 0) rawTarget.substring(qIdx + 1) else ""
            val query = parseQuery(queryStr)

            if (!isAllowedHost(headers["host"])) {
                writeHttpResponse(output, HttpResponse.json(403, """{"ok":false,"code":"FORBIDDEN_HOST","error":"Forbidden Host"}"""))
                socket.close()
                return
            }

            if (headers["upgrade"]?.equals("websocket", ignoreCase = true) == true) {
                if (!isAllowedOrigin(headers["origin"])) {
                    output.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII))
                    output.flush()
                    socket.close()
                    return
                }
                val wsToken = extractBearerOrHeaderToken(headers).ifEmpty { query["token"].orEmpty().trim() }
                if (!isValidToken(wsToken)) {
                    output.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n".toByteArray(Charsets.US_ASCII))
                    output.flush()
                    socket.close()
                    return
                }
                val wsKey = headers["sec-websocket-key"]
                if (wsKey.isNullOrBlank()) {
                    socket.close()
                    return
                }
                val accept = computeWsAccept(wsKey)
                val handshake = buildString {
                    append("HTTP/1.1 101 Switching Protocols\r\n")
                    append("Upgrade: websocket\r\n")
                    append("Connection: Upgrade\r\n")
                    append("Sec-WebSocket-Accept: ").append(accept).append("\r\n\r\n")
                }
                output.write(handshake.toByteArray(Charsets.US_ASCII))
                output.flush()

                val ws = WsConnection(socket, input, output)
                wsHandler(path, query, ws)
                ws.readLoop()
                return
            }

            val contentLen = headers["content-length"]?.toIntOrNull()?.coerceIn(0, 6 * 1024 * 1024) ?: 0
            val body = ByteArray(contentLen)
            var readOff = 0
            while (readOff < contentLen) {
                val n = input.read(body, readOff, contentLen - readOff)
                if (n <= 0) break
                readOff += n
            }
            val finalBody = if (readOff == contentLen) body else body.copyOf(readOff)

            val req = HttpRequest(method, path, query, headers, finalBody)
            val resp = if (path.startsWith("/api/")) {
                val fetchSite = headers["sec-fetch-site"]?.trim()?.lowercase(Locale.US).orEmpty()
                if (!isAllowedOrigin(headers["origin"]) || (fetchSite.isNotEmpty() && fetchSite != "same-origin" && fetchSite != "none")) {
                    HttpResponse.json(403, """{"ok":false,"code":"FORBIDDEN_ORIGIN","error":"Запрос отклонён (недопустимый Origin)"}""")
                } else {
                    val allowQuery = path == "/api/sftp/download" || path == "/api/sftp/download-dir"
                    val tok = extractBearerOrHeaderToken(headers).ifEmpty { if (allowQuery) query["token"].orEmpty().trim() else "" }
                    if (!isValidToken(tok)) {
                        HttpResponse.json(401, """{"ok":false,"code":"AUTH_REQUIRED","error":"Требуется токен локальной сессии"}""")
                    } else {
                        val apiResp = apiHandler.handle(req)
                        apiResp.copy(extraHeaders = apiResp.extraHeaders + ("Cache-Control" to "no-store"))
                    }
                }
            } else {
                serveStatic(path)
            }

            writeHttpResponse(output, resp)
            socket.close()
        } catch (_: Exception) {
            try { socket.close() } catch (_: Exception) {}
        }
    }

    private fun serveStatic(rawPath: String): HttpResponse {
        val clean = when {
            rawPath == "/" || rawPath.isBlank() -> "index.html"
            else -> rawPath.trimStart('/')
        }
        if (clean.contains("..")) {
            return HttpResponse.json(403, """{"ok":false,"error":"Forbidden"}""")
        }
        return try {
            val bytes = assets.open("web/$clean").use { it.readBytes() }
            HttpResponse.bytes(200, mimeFor(clean), bytes, mapOf("Cache-Control" to "no-cache"))
        } catch (_: Exception) {
            HttpResponse.bytes(404, "text/plain; charset=utf-8", "Not found".toByteArray(Charsets.UTF_8))
        }
    }

    private fun mimeFor(path: String): String = when {
        path.endsWith(".html") -> "text/html; charset=utf-8"
        path.endsWith(".css") -> "text/css; charset=utf-8"
        path.endsWith(".js") -> "application/javascript; charset=utf-8"
        path.endsWith(".json") -> "application/json; charset=utf-8"
        path.endsWith(".svg") -> "image/svg+xml"
        path.endsWith(".ico") -> "image/x-icon"
        path.endsWith(".png") -> "image/png"
        else -> "application/octet-stream"
    }

    private fun writeHttpResponse(output: OutputStream, resp: HttpResponse) {
        val statusText = when (resp.status) {
            200 -> "OK"
            400 -> "Bad Request"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            409 -> "Conflict"
            500 -> "Internal Server Error"
            else -> "OK"
        }
        val sb = StringBuilder()
        sb.append("HTTP/1.1 ").append(resp.status).append(' ').append(statusText).append("\r\n")
        sb.append("Content-Type: ").append(resp.contentType).append("\r\n")
        sb.append("Content-Length: ").append(resp.body.size).append("\r\n")
        sb.append("X-Content-Type-Options: nosniff\r\n")
        sb.append("X-Frame-Options: DENY\r\n")
        sb.append("Referrer-Policy: no-referrer\r\n")
        sb.append("Connection: close\r\n")
        for ((k, v) in resp.extraHeaders) {
            sb.append(k).append(": ").append(v).append("\r\n")
        }
        sb.append("\r\n")
        output.write(sb.toString().toByteArray(Charsets.US_ASCII))
        if (resp.body.isNotEmpty()) output.write(resp.body)
        output.flush()
    }

    private fun readAsciiLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream(128)
        var any = false
        while (true) {
            val b = input.read()
            if (b < 0) return if (any) buf.toString("US-ASCII") else null
            any = true
            if (b == '\n'.code) break
            if (b != '\r'.code) buf.write(b)
        }
        return buf.toString("US-ASCII")
    }

    private fun parseQuery(qs: String): Map<String, String> {
        if (qs.isBlank()) return emptyMap()
        val map = LinkedHashMap<String, String>()
        for (pair in qs.split('&')) {
            if (pair.isBlank()) continue
            val eq = pair.indexOf('=')
            val k = if (eq >= 0) decodeUrl(pair.substring(0, eq)) else decodeUrl(pair)
            val v = if (eq >= 0) decodeUrl(pair.substring(eq + 1)) else ""
            map[k] = v
        }
        return map
    }

    private fun decodeUrl(s: String): String = try {
        URLDecoder.decode(s, "UTF-8")
    } catch (_: Exception) {
        s
    }

    private fun computeWsAccept(key: String): String {
        val magic = (key.trim() + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.US_ASCII)
        val sha1 = MessageDigest.getInstance("SHA-1").digest(magic)
        return Base64.encodeToString(sha1, Base64.NO_WRAP)
    }
}

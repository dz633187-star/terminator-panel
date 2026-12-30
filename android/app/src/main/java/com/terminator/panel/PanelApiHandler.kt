package com.terminator.panel

import android.os.Build
import com.jcraft.jsch.ChannelSftp
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.Vector
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.random.Random

const val SFTP_PYZIP_SCRIPT: String =
    "import io, os, stat, sys, time, shutil, zipfile\n" +
        "class PipeOut(io.RawIOBase):\n" +
        "    def __init__(self, raw): self._raw = raw\n" +
        "    def writable(self): return True\n" +
        "    def seekable(self): return False\n" +
        "    def write(self, b): return self._raw.write(b)\n" +
        "    def flush(self): self._raw.flush()\n" +
        "parent, target = sys.argv[1], sys.argv[2]\n" +
        "os.chdir(parent)\n" +
        "def clean_name(p): return p.replace(os.sep, \"/\").lstrip(\"/\").encode(\"utf-8\", \"replace\").decode(\"utf-8\")\n" +
        "def dos_dt(st):\n" +
        "    tm = time.localtime(st.st_mtime)\n" +
        "    return (max(tm.tm_year, 1980), tm.tm_mon, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec)\n" +
        "with zipfile.ZipFile(PipeOut(sys.stdout.buffer), \"w\", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as zf:\n" +
        "    for root, dirs, files in os.walk(target, followlinks=False):\n" +
        "        rel_root = \"\" if root == \".\" else root[2:] if root.startswith(\"./\") else root\n" +
        "        if rel_root and not dirs and not files:\n" +
        "            try:\n" +
        "                st = os.lstat(rel_root)\n" +
        "                arc = clean_name(rel_root).rstrip(\"/\") + \"/\"\n" +
        "                if arc != \"/\":\n" +
        "                    zi = zipfile.ZipInfo(arc, date_time=dos_dt(st))\n" +
        "                    zi.external_attr = ((st.st_mode & 0xFFFF) << 16) | 0x10\n" +
        "                    zf.writestr(zi, b\"\")\n" +
        "            except OSError:\n" +
        "                pass\n" +
        "        for f in files:\n" +
        "            full = os.path.join(root, f)\n" +
        "            rel = os.path.join(rel_root, f) if rel_root else f\n" +
        "            try:\n" +
        "                st = os.lstat(full)\n" +
        "                if not stat.S_ISREG(st.st_mode): continue\n" +
        "                zi = zipfile.ZipInfo(clean_name(rel), date_time=dos_dt(st))\n" +
        "                zi.compress_type = zipfile.ZIP_DEFLATED\n" +
        "                zi.external_attr = (st.st_mode & 0xFFFF) << 16\n" +
        "                with open(full, \"rb\") as src, zf.open(zi, \"w\") as dst:\n" +
        "                    shutil.copyfileobj(src, dst, 65536)\n" +
        "            except OSError:\n" +
        "                continue"

class PanelApiHandler(
    private val store: DataStore,
    private val ssh: SshManager
) {
    companion object {
        const val APP_VERSION = "1.3.2"
        const val GITHUB_REPO = "dz633187-star/terminator-panel"
    }

    private val startTimeMs = System.currentTimeMillis()
    @Volatile var localPort: Int = 0

    fun handle(req: HttpRequest): HttpResponse {
        val p = req.path
        val m = req.method
        return try {
            when {
                m == "GET" && p == "/api/app/update-check" -> handleUpdateCheck()
                m == "GET" && p == "/api/status" -> okJson(ssh.getStatusJson(getSessionId(req)))
                m == "POST" && p == "/api/connect" -> handleConnect(req)
                m == "POST" && p == "/api/disconnect" -> handleDisconnect(req)
                m == "POST" && p == "/api/setup-ssh-key" -> handleSetupKey(req)
                m == "GET" && p == "/api/ssh/known-hosts" -> okJson(JSONObject().put("items", ssh.listKnownHosts()))
                m == "DELETE" && p == "/api/ssh/known-hosts" -> handleKnownHostDelete(req)
                m == "GET" && p == "/api/diagnostics" -> handleDiagnostics(req)
                m == "GET" && p == "/api/telemetry" -> handleTelemetry(req)
                m == "GET" && p == "/api/docker" -> handleDockerList(req)
                m == "GET" && p == "/api/docker/df" -> handleDockerDf(req)
                m == "POST" && p == "/api/docker/prune" -> handleDockerPrune(req)
                m == "POST" && p.startsWith("/api/docker/compose/") -> handleDockerCompose(req, p.removePrefix("/api/docker/compose/"))
                m == "GET" && p.startsWith("/api/docker/") && p.endsWith("/logs") -> {
                    val id = p.removePrefix("/api/docker/").removeSuffix("/logs")
                    handleDockerLogs(req, id)
                }
                m == "POST" && p.startsWith("/api/docker/") -> {
                    val rest = p.removePrefix("/api/docker/").split("/")
                    if (rest.size == 2) handleDockerAction(req, rest[0], rest[1])
                    else errJson(404, "Not found")
                }
                m == "GET" && p == "/api/sites" -> handleSites(req)
                m == "POST" && p == "/api/sites/check" -> handleSitesCheck(req)
                m == "GET" && p == "/api/passwords" -> handlePasswordsList()
                m == "POST" && p == "/api/passwords/export" -> handlePasswordsExport()
                m == "POST" && p == "/api/passwords/import" -> handlePasswordsImport(req)
                m == "POST" && p.startsWith("/api/passwords/") && p.endsWith("/reveal") -> {
                    val id = p.removePrefix("/api/passwords/").removeSuffix("/reveal")
                    handlePasswordReveal(id)
                }
                m == "POST" && p == "/api/passwords" -> handlePasswordsCreate(req)
                m == "PUT" && p.startsWith("/api/passwords/") -> handlePasswordsUpdate(req, p.removePrefix("/api/passwords/"))
                m == "DELETE" && p.startsWith("/api/passwords/") -> handlePasswordsDelete(p.removePrefix("/api/passwords/"))
                m == "GET" && p == "/api/servers" -> handleServersList()
                m == "POST" && p == "/api/servers/import" -> handleServersImport(req)
                m == "POST" && p == "/api/servers/reorder" -> handleServersReorder(req)
                m == "POST" && p == "/api/servers" -> handleServersSave(req)
                m == "DELETE" && p.startsWith("/api/servers/") -> handleServersDelete(p.removePrefix("/api/servers/"))
                m == "GET" && p == "/api/settings" -> okJson(JSONObject().put("settings", store.readSettings()))
                m == "POST" && p == "/api/settings" -> handleSettingsSave(req)
                m == "GET" && p == "/api/sftp/list" -> handleSftpList(req)
                m == "GET" && p == "/api/sftp/read" -> handleSftpRead(req)
                m == "POST" && p == "/api/sftp/write" -> handleSftpWrite(req)
                m == "GET" && p == "/api/sftp/download" -> handleSftpDownload(req)
                m == "GET" && p == "/api/sftp/download-dir" -> handleSftpDownloadDir(req)
                m == "POST" && p == "/api/sftp/dir-sizes" -> handleSftpDirSizes(req)
                m == "POST" && p == "/api/sftp/mkdir" -> handleSftpMkdir(req)
                m == "POST" && p == "/api/sftp/delete" -> handleSftpDelete(req)
                m == "GET" && p == "/api/services" -> handleServicesList(req)
                m == "POST" && p == "/api/wol/detect" -> handleWolDetect(req)
                m == "POST" && p == "/api/wol/device/probe" -> handleWolDeviceProbe(req)
                m == "POST" && p == "/api/wol/wake" -> handleWolWake(req)
                m == "POST" && p.startsWith("/api/services/") -> {
                    val rest = p.removePrefix("/api/services/").split("/")
                    if (rest.size == 2) handleServiceAction(req, rest[0], rest[1])
                    else errJson(404, "Not found")
                }
                else -> errJson(404, "API route not found: $m $p")
            }
        } catch (err: NotConnectedException) {
            HttpResponse.json(
                401,
                JSONObject()
                    .put("ok", false)
                    .put("code", "NOT_CONNECTED")
                    .put("error", "Сначала подключитесь по SSH к серверу")
                    .toString()
            )
        } catch (err: Exception) {
            store.recordLog("error", "api", err.message ?: "Internal error")
            errJson(500, err.message ?: "Internal error")
        }
    }

    private fun okJson(obj: JSONObject): HttpResponse {
        obj.put("ok", true)
        return HttpResponse.json(200, obj.toString())
    }

    private fun errJson(status: Int, message: String, extra: JSONObject? = null): HttpResponse {
        val obj = extra ?: JSONObject()
        obj.put("ok", false)
        obj.put("error", message)
        return HttpResponse.json(status, obj.toString())
    }

    private fun parseBody(req: HttpRequest): JSONObject {
        val txt = req.bodyText().trim()
        if (txt.isEmpty()) return JSONObject()
        return try {
            JSONObject(txt)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun getSessionId(req: HttpRequest, body: JSONObject? = null): String {
        val h = req.headers["x-session-id"]
        if (!h.isNullOrBlank()) return h
        val q = req.query["sessionId"]
        if (!q.isNullOrBlank()) return q
        val b = body?.optString("sessionId")
        if (!b.isNullOrBlank()) return b
        return "default"
    }

    private fun nowIso(): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        return fmt.format(Date())
    }

    private fun newId(): String {
        val chars = "0123456789abcdefghijklmnopqrstuvwxyz"
        val suffix = (1..5).map { chars[Random.nextInt(chars.length)] }.joinToString("")
        return "${System.currentTimeMillis()}-$suffix"
    }

    private fun handleUpdateCheck(): HttpResponse {
        return okJson(
            JSONObject()
                .put("currentVersion", APP_VERSION)
                .put("latestVersion", APP_VERSION)
                .put("hasUpdate", false)
        )
    }

    private fun resolveStoredServerPassword(body: JSONObject): String {
        val serverId = body.optString("serverId", "").trim()
        val host = body.optString("host", "").trim()
        val host2 = body.optString("host2", "").trim()
        val port = body.optInt("port", 22).let { if (it > 0) it else 22 }
        val username = body.optString("username", "").trim()
        val items = store.readServers().optJSONArray("items") ?: JSONArray()
        var found: JSONObject? = null
        if (serverId.isNotEmpty()) {
            for (i in 0 until items.length()) {
                val s = items.optJSONObject(i) ?: continue
                if (s.optString("id") == serverId) { found = s; break }
            }
        }
        if (found == null && host.isNotEmpty() && username.isNotEmpty()) {
            for (i in 0 until items.length()) {
                val s = items.optJSONObject(i) ?: continue
                if (s.optInt("port", 22) != port || s.optString("username") != username) continue
                val h1 = s.optString("host", "")
                val h2 = s.optString("host2", "")
                if (h1 == host || (h2.isNotEmpty() && h2 == host) || (host2.isNotEmpty() && (h1 == host2 || h2 == host2))) {
                    found = s
                    break
                }
            }
        }
        if (found == null) return ""
        val enc = found.optString("password", "")
        if (enc.isEmpty()) return ""
        return store.decryptSecret(enc, "server:${found.optString("id")}")
    }

    private fun handleKnownHostDelete(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val host = body.optString("host", "").trim()
        if (host.isEmpty()) return errJson(400, "Укажите хост")
        val port = body.optInt("port", 22).let { if (it > 0) it else 22 }
        val removed = ssh.removeKnownHost(host, port)
        return okJson(JSONObject().put("removed", removed).put("items", ssh.listKnownHosts()))
    }

    private fun handleConnect(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val sessionId = getSessionId(req, body)
        return try {
            val rawPass = body.optString("password", "")
            val effectivePass = if (rawPass.isNotEmpty()) rawPass else resolveStoredServerPassword(body)
            val status = ssh.connect(
                sessionId = sessionId,
                host = if (body.has("host")) body.optString("host", "") else null,
                host2 = if (body.has("host2")) body.optString("host2", "") else null,
                port = if (body.has("port")) body.optInt("port", 22) else null,
                username = if (body.has("username")) body.optString("username", "") else null,
                password = effectivePass,
                passphrase = if (body.has("passphrase")) body.optString("passphrase", "") else null,
                useKey = if (body.has("useKey")) body.optBoolean("useKey", true) else true,
                forceReconnect = body.optBoolean("forceReconnect", false),
                trustHostKey = body.optBoolean("trustHostKey", false),
                replaceHostKey = body.optBoolean("replaceHostKey", false),
                expectedFingerprint = body.optString("expectedFingerprint", "")
            )
            store.recordLog("info", "ssh", "Connected ${status.optString("username")}@${status.optString("host")}:${status.optInt("port")} (session=$sessionId)")
            okJson(status)
        } catch (hk: HostKeyException) {
            store.recordLog("warn", "ssh", "${hk.code} for ${hk.hostKey.optString("host")}:${hk.hostKey.optInt("port")}")
            HttpResponse.json(
                409,
                ssh.getStatusJson(sessionId)
                    .put("ok", false)
                    .put("code", hk.code)
                    .put("error", hk.message ?: "Host key verification required")
                    .put("hostKey", hk.hostKey)
                    .toString()
            )
        } catch (err: Exception) {
            store.recordLog("error", "ssh", "Connect failed ($sessionId): ${err.message}")
            errJson(400, err.message ?: "Не удалось подключиться по SSH", ssh.getStatusJson(sessionId))
        }
    }

    private fun handleDisconnect(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val sessionId = getSessionId(req, body)
        ssh.disconnect(sessionId)
        store.recordLog("info", "ssh", "Disconnected session $sessionId")
        return okJson(ssh.getStatusJson(sessionId))
    }

    private fun handleSetupKey(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val sessionId = getSessionId(req, body)
        return try {
            val rawPass = body.optString("password", "")
            val effectivePass = if (rawPass.isNotEmpty()) rawPass else resolveStoredServerPassword(body)
            val status = ssh.installPublicKey(
                sessionId = sessionId,
                host = if (body.has("host")) body.optString("host", "") else null,
                host2 = if (body.has("host2")) body.optString("host2", "") else null,
                port = if (body.has("port")) body.optInt("port", 22) else null,
                username = if (body.has("username")) body.optString("username", "") else null,
                password = effectivePass,
                trustHostKey = body.optBoolean("trustHostKey", false),
                replaceHostKey = body.optBoolean("replaceHostKey", false),
                expectedFingerprint = body.optString("expectedFingerprint", "")
            )
            store.recordLog("info", "ssh", "Public key installed on ${status.optString("host")}")
            okJson(status)
        } catch (hk: HostKeyException) {
            HttpResponse.json(
                409,
                ssh.getStatusJson(sessionId)
                    .put("ok", false)
                    .put("code", hk.code)
                    .put("error", hk.message ?: "Host key verification required")
                    .put("hostKey", hk.hostKey)
                    .toString()
            )
        } catch (err: Exception) {
            store.recordLog("error", "ssh", "Key setup failed: ${err.message}")
            errJson(400, err.message ?: "Не удалось установить SSH-ключ")
        }
    }

    private fun handleDiagnostics(req: HttpRequest): HttpResponse {
        val sessionId = getSessionId(req)
        val session = ssh.getSession(sessionId)
        val serversData = store.readServers()
        val passwordsData = store.readPasswords()

        val pingJson = JSONObject()
        if (!session.connected || session.session?.isConnected != true) {
            pingJson.put("ok", false).put("skipped", true).put("reason", "not_connected")
        } else {
            val t0 = System.currentTimeMillis()
            try {
                val out = ssh.exec("echo pong", 5000, sessionId)
                pingJson.put("ok", out.stdout.trim() == "pong")
                    .put("latencyMs", System.currentTimeMillis() - t0)
                    .put("error", if (out.code == 0) "" else out.stderr)
            } catch (err: Exception) {
                pingJson.put("ok", false)
                    .put("latencyMs", System.currentTimeMillis() - t0)
                    .put("error", err.message ?: "SSH ping failed")
            }
        }

        val ghJson = JSONObject()
        val ghT0 = System.currentTimeMillis()
        try {
            val conn = (URL("https://api.github.com/repos/$GITHUB_REPO/releases/latest").openConnection() as HttpURLConnection).apply {
                connectTimeout = 5000
                readTimeout = 5000
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("User-Agent", "TerminatorPanel-Android")
            }
            val code = conn.responseCode
            var tag = ""
            if (code in 200..299) {
                val txt = conn.inputStream.bufferedReader().use { it.readText() }
                tag = JSONObject(txt).optString("tag_name", "")
            }
            conn.disconnect()
            ghJson.put("ok", code in 200..299)
                .put("status", code)
                .put("latencyMs", System.currentTimeMillis() - ghT0)
                .put("latestTag", tag)
                .put("error", if (code in 200..299) "" else "HTTP $code")
        } catch (err: Exception) {
            ghJson.put("ok", false)
                .put("status", 0)
                .put("latencyMs", System.currentTimeMillis() - ghT0)
                .put("latestTag", "")
                .put("error", err.message ?: "Network error")
        }

        val rt = Runtime.getRuntime()
        val usedMemMb = ((rt.totalMemory() - rt.freeMemory()) / (1024 * 1024)).toInt()
        val maxMemMb = (rt.maxMemory() / (1024 * 1024)).toInt()

        val keysArr = JSONArray()
        for (k in ssh.getAvailableKeys()) keysArr.put(k.name)

        val sessionsArr = JSONArray()
        for (s in ssh.getAllSessions()) {
            val target = if (s.host.isNotBlank()) "${s.username.ifBlank { "?" }}@${s.host}:${s.port}" else "—"
            sessionsArr.put(
                JSONObject()
                    .put("sessionId", s.id)
                    .put("connected", s.connected && (s.session?.isConnected == true))
                    .put("connecting", s.connecting)
                    .put("target", target)
                    .put("lastError", s.lastError ?: "")
            )
        }

        val logsArr = JSONArray()
        for (l in store.getLogs(50)) {
            logsArr.put(
                JSONObject()
                    .put("ts", l.ts)
                    .put("level", l.level)
                    .put("source", l.source)
                    .put("message", l.message)
            )
        }

        val targetStr = if (session.host.isNotBlank()) "${session.username.ifBlank { "?" }}@${session.host}:${session.port}" else "—"
        val diag = JSONObject()
            .put("generatedAt", nowIso())
            .put(
                "app",
                JSONObject()
                    .put("version", APP_VERSION)
                    .put("runtimeMode", "android-webview")
                    .put("dataDir", store.dataDir.absolutePath)
                    .put("port", localPort)
                    .put("uptimeSec", ((System.currentTimeMillis() - startTimeMs) / 1000L).toInt())
                    .put("usedMemMb", usedMemMb)
                    .put("maxMemMb", maxMemMb)
            )
            .put(
                "system",
                JSONObject()
                    .put("platform", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
                    .put("device", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                    .put("abi", Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64")
                    .put("timezone", TimeZone.getDefault().id)
                    .put("availableKeys", keysArr)
            )
            .put("network", JSONObject().put("github", ghJson))
            .put(
                "ssh",
                JSONObject()
                    .put("currentSessionId", sessionId)
                    .put("connected", session.connected && (session.session?.isConnected == true))
                    .put("target", targetStr)
                    .put("lastError", session.lastError ?: "")
                    .put("ping", pingJson)
                    .put("staticInfo", session.staticInfo ?: JSONObject.NULL)
                    .put("sessions", sessionsArr)
            )
            .put(
                "counts",
                JSONObject()
                    .put("savedServers", serversData.optJSONArray("items")?.length() ?: 0)
                    .put("savedPasswords", passwordsData.length())
            )
            .put("logs", logsArr)

        return okJson(JSONObject().put("diagnostics", diag))
    }

    // --- Telemetry ---
    private fun parseProcStatCpu(line: String?): Pair<Long, Long>? {
        val parts = (line ?: "").trim().split(Regex("\\s+")).drop(1).mapNotNull { it.toLongOrNull() }
        if (parts.size < 4) return null
        val total = parts.sum()
        val idle = parts[3] + (parts.getOrNull(4) ?: 0L)
        return total to idle
    }

    private fun handleTelemetry(req: HttpRequest): HttpResponse {
        val sessionId = getSessionId(req)
        val session = ssh.getSession(sessionId)
        val needStatic = session.staticInfo == null
        val needInitialCpuSample = !session.hasPrevCpu

        val scriptParts = ArrayList<String>()
        if (needStatic) {
            scriptParts.add("echo \"HOSTNAME=$(hostname)\"")
            scriptParts.add("echo \"OS=$(. /etc/os-release 2>/dev/null && echo \"\$PRETTY_NAME\" || uname -s)\"")
            scriptParts.add("echo \"KERNEL=$(uname -r)\"")
            scriptParts.add("echo \"CORES=$(nproc 2>/dev/null || echo 1)\"")
            scriptParts.add("echo \"DOCKER_VER=$(docker --version 2>/dev/null || echo none)\"")
        }
        scriptParts.add("echo \"UPTIME=$(uptime -p 2>/dev/null || uptime)\"")
        scriptParts.add("echo \"LOAD=$(cat /proc/loadavg 2>/dev/null | awk '{print $1\" \"$2\" \"$3}')\"")
        scriptParts.add("echo \"CPU_STAT=$(head -n1 /proc/stat 2>/dev/null)\"")
        if (needInitialCpuSample) {
            scriptParts.add("sleep 0.1; echo \"CPU_STAT2=$(head -n1 /proc/stat 2>/dev/null)\"")
        }
        scriptParts.add("echo \"MEM=$(free -m 2>/dev/null | awk '/Mem:/ {print $3\" \"$2}')\"")
        scriptParts.add("echo \"DISK=$(df -BG / 2>/dev/null | awk 'NR==2 {gsub(\"G\",\"\"); print $3\" \"$2\" \"$5}')\"")
        scriptParts.add("echo \"NET=$(awk '/:/ && $1 !~ /lo:/ {rx+=$2; tx+=$10} END {print rx\" \"tx}' /proc/net/dev 2>/dev/null)\"")
        scriptParts.add("if command -v nvidia-smi >/dev/null 2>&1; then echo \"GPU_NVIDIA=$(nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null | head -n1)\"; fi")
        scriptParts.add("if [ -r /sys/class/drm/card0/device/gpu_busy_percent ]; then echo \"GPU_AMD_UTIL=$(cat /sys/class/drm/card0/device/gpu_busy_percent 2>/dev/null)\"; fi")
        scriptParts.add("if [ -r /sys/class/drm/card0/device/mem_info_vram_used ]; then echo \"GPU_AMD_VRAM=$(cat /sys/class/drm/card0/device/mem_info_vram_used 2>/dev/null) $(cat /sys/class/drm/card0/device/mem_info_vram_total 2>/dev/null)\"; fi")
        scriptParts.add("echo \"GPU_AMD_TEMP=$(cat /sys/class/drm/card0/device/hwmon/hwmon*/temp1_input 2>/dev/null | head -n1)\"")
        scriptParts.add("echo \"CPU_TEMP=$(for h in /sys/class/hwmon/hwmon*; do n=$(cat \"\$h/name\" 2>/dev/null); case \"\$n\" in coretemp|k10temp|zenpower|cpu_thermal|acpitz) cat \"\$h\"/temp1_input 2>/dev/null; break;; esac; done; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null | head -n1)\"")

        val res = ssh.exec(scriptParts.joinToString("; "), 15000, sessionId)
        val data = HashMap<String, String>()
        for (line in res.stdout.split('\n')) {
            val idx = line.indexOf('=')
            if (idx > 0) {
                data[line.substring(0, idx).trim()] = line.substring(idx + 1).trim()
            }
        }

        if (needStatic) {
            val dVer = data["DOCKER_VER"] ?: "none"
            session.staticInfo = JSONObject()
                .put("hostname", data["HOSTNAME"]?.takeIf { it.isNotBlank() } ?: session.host)
                .put("os", data["OS"]?.takeIf { it.isNotBlank() } ?: "Linux")
                .put("kernel", data["KERNEL"] ?: "")
                .put("cores", data["CORES"]?.toIntOrNull() ?: 1)
                .put("dockerAvailable", dVer != "none" && dVer.isNotBlank())
                .put("dockerVersion", dVer)
        }

        var cpuPercent = 0
        val stat1 = parseProcStatCpu(data["CPU_STAT"])
        val stat2 = parseProcStatCpu(data["CPU_STAT2"])
        if (stat1 != null && stat2 != null) {
            val dt = stat2.first - stat1.first
            val di = stat2.second - stat1.second
            cpuPercent = if (dt > 0) (((dt - di) * 100.0) / dt).roundToInt() else 0
            session.prevCpuTotal = stat2.first
            session.prevCpuIdle = stat2.second
            session.hasPrevCpu = true
        } else if (stat1 != null && session.hasPrevCpu) {
            val dt = stat1.first - session.prevCpuTotal
            val di = stat1.second - session.prevCpuIdle
            cpuPercent = if (dt > 0) (((dt - di) * 100.0) / dt).roundToInt() else 0
            session.prevCpuTotal = stat1.first
            session.prevCpuIdle = stat1.second
        } else if (stat1 != null) {
            session.prevCpuTotal = stat1.first
            session.prevCpuIdle = stat1.second
            session.hasPrevCpu = true
        }

        val memParts = (data["MEM"] ?: "0 0").split(Regex("\\s+"))
        val memUsed = memParts.getOrNull(0)?.toIntOrNull() ?: 0
        val memTotal = memParts.getOrNull(1)?.toIntOrNull() ?: 0

        val diskParts = (data["DISK"] ?: "0 0 0%").split(Regex("\\s+"))
        val diskUsed = diskParts.getOrNull(0)?.toDoubleOrNull()?.roundToInt() ?: 0
        val diskTotal = diskParts.getOrNull(1)?.toDoubleOrNull()?.roundToInt() ?: 0
        val diskPct = diskParts.getOrNull(2)?.replace("%", "")?.toIntOrNull() ?: 0

        val netParts = (data["NET"] ?: "0 0").split(Regex("\\s+"))
        val netRx = netParts.getOrNull(0)?.toLongOrNull() ?: 0L
        val netTx = netParts.getOrNull(1)?.toLongOrNull() ?: 0L

        val gpu = JSONObject()
            .put("available", false)
            .put("name", "")
            .put("utilPercent", 0)
            .put("memUsedMb", 0)
            .put("memTotalMb", 0)
            .put("tempC", JSONObject.NULL)

        val nvidiaRaw = data["GPU_NVIDIA"]
        val amdUtilRaw = data["GPU_AMD_UTIL"]
        if (!nvidiaRaw.isNullOrBlank()) {
            val p = nvidiaRaw.split(',').map { it.trim() }
            gpu.put("available", true)
                .put("name", p.getOrNull(0)?.ifBlank { "NVIDIA GPU" } ?: "NVIDIA GPU")
                .put("utilPercent", min(100, max(0, p.getOrNull(1)?.toDoubleOrNull()?.roundToInt() ?: 0)))
                .put("memUsedMb", p.getOrNull(2)?.toDoubleOrNull()?.roundToInt() ?: 0)
                .put("memTotalMb", p.getOrNull(3)?.toDoubleOrNull()?.roundToInt() ?: 0)
            val t = p.getOrNull(4)?.toDoubleOrNull()?.roundToInt()
            gpu.put("tempC", t ?: JSONObject.NULL)
        } else if (amdUtilRaw != null) {
            val vp = (data["GPU_AMD_VRAM"] ?: "0 0").split(Regex("\\s+"))
            val vUsed = vp.getOrNull(0)?.toLongOrNull() ?: 0L
            val vTotal = vp.getOrNull(1)?.toLongOrNull() ?: 0L
            val rawT = data["GPU_AMD_TEMP"]?.toDoubleOrNull() ?: 0.0
            val tempC = if (rawT > 0) (if (rawT > 1000) (rawT / 1000.0).roundToInt() else rawT.roundToInt()) else null
            gpu.put("available", true)
                .put("name", "AMD GPU")
                .put("utilPercent", min(100, max(0, amdUtilRaw.toDoubleOrNull()?.roundToInt() ?: 0)))
                .put("memUsedMb", (vUsed / (1024L * 1024L)).toInt())
                .put("memTotalMb", (vTotal / (1024L * 1024L)).toInt())
                .put("tempC", tempC ?: JSONObject.NULL)
        }

        val rawCpuT = data["CPU_TEMP"]?.trim()?.split(Regex("\\s+"))?.firstOrNull()?.toDoubleOrNull() ?: 0.0
        val cpuTempC = if (rawCpuT > 0) (if (rawCpuT > 1000) (rawCpuT / 1000.0).roundToInt() else rawCpuT.roundToInt()) else null
        val si = session.staticInfo ?: JSONObject()

        val tele = JSONObject()
            .put("hostname", si.optString("hostname", session.host))
            .put("os", si.optString("os", "Linux"))
            .put("kernel", si.optString("kernel", ""))
            .put("uptime", (data["UPTIME"] ?: "").replace(Regex("^up\\s+", RegexOption.IGNORE_CASE), ""))
            .put("load", data["LOAD"] ?: "0.00 0.00 0.00")
            .put("cores", si.optInt("cores", 1))
            .put("cpuPercent", min(100, max(0, cpuPercent)))
            .put("cpuTempC", cpuTempC ?: JSONObject.NULL)
            .put("memUsedMb", memUsed)
            .put("memTotalMb", memTotal)
            .put("diskUsedGb", diskUsed)
            .put("diskTotalGb", diskTotal)
            .put("diskPercent", diskPct)
            .put("netRxBytes", netRx)
            .put("netTxBytes", netTx)
            .put("gpu", gpu)
            .put("dockerAvailable", si.optBoolean("dockerAvailable", false))
            .put("dockerVersion", si.optString("dockerVersion", ""))

        return okJson(JSONObject().put("telemetry", tele))
    }

    // --- Docker ---
    private fun parseJsonLines(text: String): List<JSONObject> {
        val list = ArrayList<JSONObject>()
        for (line in text.split('\n')) {
            val tr = line.trim()
            if (tr.isEmpty()) continue
            try {
                list.add(JSONObject(tr))
            } catch (_: Exception) {}
        }
        return list
    }

    private fun handleDockerList(req: HttpRequest): HttpResponse {
        val sessionId = getSessionId(req)
        val cmd = listOf(
            "docker ps -a --no-trunc --format \"{{json .}}\" 2>&1",
            "echo \"===STATS===\"",
            "docker stats --no-stream --format \"{{json .}}\" 2>/dev/null || true",
            "echo \"===IMAGES===\"",
            "docker images --format \"{{json .}}\" 2>/dev/null || true"
        ).joinToString("; ")

        val out = ssh.exec(cmd, 20000, sessionId).stdout
        val psPart = out.substringBefore("===STATS===")
        val rest = if (out.contains("===STATS===")) out.substringAfter("===STATS===") else ""
        val statsPart = rest.substringBefore("===IMAGES===")
        val imagesPart = if (rest.contains("===IMAGES===")) rest.substringAfter("===IMAGES===") else ""

        if (psPart.contains("permission denied") || psPart.contains("Cannot connect to the Docker daemon")) {
            return okJson(
                JSONObject()
                    .put("dockerError", psPart.trim())
                    .put("containers", JSONArray())
                    .put("images", JSONArray())
            )
        }

        val rawContainers = parseJsonLines(psPart)
        val rawStats = parseJsonLines(statsPart)
        val rawImages = parseJsonLines(imagesPart)

        val statsMap = HashMap<String, JSONObject>()
        for (st in rawStats) {
            val key = st.optString("Name").ifBlank { st.optString("ID") }
            if (key.isNotBlank()) statsMap[key] = st
        }

        val containers = JSONArray()
        for (c in rawContainers) {
            val names = c.optString("Names")
            val cid = c.optString("ID")
            val st = statsMap[names] ?: statsMap[cid] ?: JSONObject()
            val labels = HashMap<String, String>()
            val rawLabels = c.optString("Labels")
            if (rawLabels.isNotBlank()) {
                for (pair in rawLabels.split(',')) {
                    val eq = pair.indexOf('=')
                    if (eq > 0) labels[pair.substring(0, eq).trim()] = pair.substring(eq + 1).trim()
                }
            }
            containers.put(
                JSONObject()
                    .put("id", cid)
                    .put("shortId", cid.take(12))
                    .put("name", names)
                    .put("image", c.optString("Image"))
                    .put("state", c.optString("State").lowercase(Locale.US))
                    .put("status", c.optString("Status"))
                    .put("ports", c.optString("Ports"))
                    .put("created", c.optString("CreatedAt").ifBlank { c.optString("RunningFor") })
                    .put("composeProject", labels["com.docker.compose.project"] ?: "")
                    .put("composeService", labels["com.docker.compose.service"] ?: "")
                    .put("composeWorkDir", labels["com.docker.compose.project.working_dir"] ?: "")
                    .put("composeConfig", labels["com.docker.compose.project.config_files"] ?: "")
                    .put("cpu", st.optString("CPUPerc").ifBlank { "—" })
                    .put("mem", st.optString("MemUsage").ifBlank { "—" })
                    .put("memPerc", st.optString("MemPerc").ifBlank { "—" })
                    .put("netIO", st.optString("NetIO").ifBlank { "—" })
            )
        }

        val images = JSONArray()
        for (img in rawImages) {
            images.put(
                JSONObject()
                    .put("id", img.optString("ID"))
                    .put("repository", img.optString("Repository"))
                    .put("tag", img.optString("Tag"))
                    .put("size", img.optString("Size"))
                    .put("created", img.optString("CreatedSince"))
            )
        }

        return okJson(JSONObject().put("containers", containers).put("images", images))
    }

    private fun handleDockerAction(req: HttpRequest, rawId: String, action: String): HttpResponse {
        val id = rawId.replace(Regex("[^a-zA-Z0-9_.-]"), "")
        val allowed = setOf("start", "stop", "restart", "pause", "unpause", "rm")
        if (!allowed.contains(action)) return errJson(400, "Недопустимое действие")
        val cmd = if (action == "rm") "docker rm -f $id" else "docker $action $id"
        val res = ssh.exec(cmd, 30000, getSessionId(req))
        if (res.code != 0) return errJson(400, res.stderr.ifBlank { res.stdout.ifBlank { "Docker error" } })
        return okJson(JSONObject().put("output", res.stdout.trim()))
    }

    private fun handleDockerLogs(req: HttpRequest, rawId: String): HttpResponse {
        val id = rawId.replace(Regex("[^a-zA-Z0-9_.-]"), "")
        val tail = (req.query["tail"]?.toIntOrNull() ?: 200).coerceIn(20, 1000)
        val res = ssh.exec("docker logs --tail $tail --timestamps $id 2>&1", 15000, getSessionId(req))
        return okJson(JSONObject().put("logs", res.stdout))
    }

    private fun handleDockerCompose(req: HttpRequest, action: String): HttpResponse {
        val allowed = setOf("up", "down", "restart", "pull")
        if (!allowed.contains(action)) return errJson(400, "Недопустимое действие Compose")
        val body = parseBody(req)
        val workDir = body.optString("workDir")
        val project = body.optString("project")
        if (workDir.isBlank()) return errJson(400, "Не указана папка проекта Compose")
        val safeDir = workDir.replace("'", "'\\''")
        val subCmd = when (action) {
            "down" -> "docker compose down"
            "restart" -> "docker compose restart"
            "pull" -> "docker compose pull && docker compose up -d"
            else -> "docker compose up -d"
        }
        val res = ssh.exec("cd '$safeDir' && $subCmd 2>&1", 120000, getSessionId(req, body))
        if (res.code != 0) return errJson(400, res.stdout.ifBlank { res.stderr.ifBlank { "Compose $project error" } })
        return okJson(JSONObject().put("output", res.stdout))
    }

    private fun handleDockerDf(req: HttpRequest): HttpResponse {
        val out = ssh.exec("docker system df --format \"{{json .}}\" 2>/dev/null || true", 15000, getSessionId(req)).stdout
        val arr = JSONArray()
        for (item in parseJsonLines(out)) arr.put(item)
        return okJson(JSONObject().put("items", arr))
    }

    private fun handleDockerPrune(req: HttpRequest): HttpResponse {
        val res = ssh.exec("docker system prune -f 2>&1", 60000, getSessionId(req))
        return okJson(JSONObject().put("output", res.stdout))
    }

    // --- Sites Discovery ---
    private fun siteObj(
        name: String,
        url: String,
        fallbackUrl: String,
        port: Int,
        protocol: String,
        source: String,
        target: String,
        ssl: Boolean
    ): JSONObject = JSONObject()
        .put("name", name)
        .put("url", url)
        .put("fallbackUrl", fallbackUrl)
        .put("port", port)
        .put("protocol", protocol)
        .put("source", source)
        .put("target", target)
        .put("ssl", ssl)

    private fun parseNginxConfig(rawText: String, hostIp: String): List<JSONObject> {
        val sites = ArrayList<JSONObject>()
        val blocks = rawText.split(Regex("server\\s*\\{")).drop(1)
        for (block in blocks) {
            val namesMatch = Regex("server_name\\s+([^;]+);").find(block)
            val listenMatches = Regex("listen\\s+([^;]+);").findAll(block).map { it.groupValues[1].trim() }.toList()
            val proxyMatch = Regex("proxy_pass\\s+([^;]+);").find(block)
            val rootMatch = Regex("root\\s+([^;]+);").find(block)
            val hasSsl = listenMatches.any { it.contains("443") || it.contains("ssl") } || Regex("ssl_certificate\\s+").containsMatchIn(block)

            val names = namesMatch?.groupValues?.get(1)?.trim()?.split(Regex("\\s+"))
                ?.filter { it.isNotBlank() && it != "_" && it != "localhost" } ?: emptyList()

            var port = 80
            for (l in listenMatches) {
                val pm = Regex("(?:^|:)(\\d+)").find(l)
                if (pm != null) {
                    port = pm.groupValues[1].toIntOrNull() ?: 80
                    if (port == 443) break
                }
            }

            val domain = names.firstOrNull() ?: hostIp
            val proto = if (hasSsl || port == 443) "https" else "http"
            val suffix = if ((proto == "http" && port == 80) || (proto == "https" && port == 443)) "" else ":$port"
            val target = proxyMatch?.groupValues?.get(1)?.trim()
                ?: rootMatch?.let { "static: ${it.groupValues[1].trim()}" }
                ?: "nginx"

            sites.add(
                siteObj(
                    name = if (names.isNotEmpty()) names.joinToString(", ") else "Nginx :$port",
                    url = "$proto://$domain$suffix",
                    fallbackUrl = "$proto://$hostIp$suffix",
                    port = port,
                    protocol = proto,
                    source = "nginx",
                    target = target,
                    ssl = hasSsl
                )
            )
        }
        return sites
    }

    private fun parseCaddyConfig(rawText: String, hostIp: String): List<JSONObject> {
        val sites = ArrayList<JSONObject>()
        var current: JSONObject? = null
        for (rawLine in rawText.split('\n')) {
            val line = rawLine.trim()
            if (line.isEmpty() || line.startsWith("#")) continue
            if (line.endsWith("{") && !line.startsWith("handle") && !line.startsWith("route")) {
                val addr = line.dropLast(1).trim().split(Regex("\\s+")).firstOrNull() ?: ""
                if (addr.isNotEmpty() && !addr.startsWith(":")) {
                    val isHttp = addr.startsWith("http://")
                    val clean = addr.replace(Regex("^https?://"), "")
                    val proto = if (isHttp) "http" else "https"
                    current = siteObj(
                        name = clean,
                        url = if (addr.startsWith("http")) addr else "https://$clean",
                        fallbackUrl = "http://$hostIp",
                        port = if (isHttp) 80 else 443,
                        protocol = proto,
                        source = "caddy",
                        target = "caddy",
                        ssl = !isHttp
                    )
                    sites.add(current)
                } else if (addr.startsWith(":")) {
                    val port = addr.drop(1).toIntOrNull() ?: 80
                    current = siteObj(
                        name = "Caddy :$port",
                        url = "http://$hostIp:$port",
                        fallbackUrl = "http://$hostIp:$port",
                        port = port,
                        protocol = "http",
                        source = "caddy",
                        target = "caddy",
                        ssl = false
                    )
                    sites.add(current)
                }
            } else if (current != null && line.startsWith("reverse_proxy")) {
                current.put("target", line.removePrefix("reverse_proxy").trim())
            } else if (line == "}") {
                current = null
            }
        }
        return sites
    }

    private fun detectPortProtocols(ports: List<Int>, sessionId: String): Map<Int, Pair<String, Int>> {
        val clean = ports.filter { it in 1..65535 }.distinct().take(30)
        if (clean.isEmpty()) return emptyMap()

        val cmd = clean.joinToString(" ") { p ->
            "(https_code=$(curl -sk -o /dev/null -w \"%{http_code}\" --max-time 1 https://127.0.0.1:$p/ 2>/dev/null || echo 000); " +
                "if [ \"\$https_code\" != \"000\" ]; then echo \"$p=https:\$https_code\"; " +
                "else http_code=$(curl -s -o /dev/null -w \"%{http_code}\" --max-time 1 http://127.0.0.1:$p/ 2>/dev/null || echo 000); echo \"$p=http:\$http_code\"; fi) &"
        } + " wait"

        val stdout = ssh.exec(cmd, 10000, sessionId).stdout
        val map = HashMap<Int, Pair<String, Int>>()
        val re = Regex("^(\\d+)=(https?):(\\d+)$")
        for (line in stdout.split('\n')) {
            val m = re.matchEntire(line.trim()) ?: continue
            val port = m.groupValues[1].toIntOrNull() ?: continue
            val proto = m.groupValues[2]
            val code = m.groupValues[3].toIntOrNull() ?: 0
            map[port] = proto to code
        }
        return map
    }

    private fun handleSites(req: HttpRequest): HttpResponse {
        val sessionId = getSessionId(req)
        val hostIp = ssh.getSession(sessionId).host
        val probeCmd = listOf(
            "echo \"===NGINX===\"",
            "cat /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf 2>/dev/null || true",
            "echo \"===CADDY===\"",
            "cat /etc/caddy/Caddyfile 2>/dev/null || true",
            "echo \"===DOCKER===\"",
            "docker ps --format \"{{json .}}\" 2>/dev/null || true",
            "echo \"===PORTS===\"",
            "ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null || true"
        ).joinToString("; ")

        val stdout = ssh.exec(probeCmd, 15000, sessionId).stdout
        val afterNginx = if (stdout.contains("===NGINX===")) stdout.substringAfter("===NGINX===") else ""
        val nginxRaw = afterNginx.substringBefore("===CADDY===")
        val afterCaddy = if (afterNginx.contains("===CADDY===")) afterNginx.substringAfter("===CADDY===") else ""
        val caddyRaw = afterCaddy.substringBefore("===DOCKER===")
        val afterDocker = if (afterCaddy.contains("===DOCKER===")) afterCaddy.substringAfter("===DOCKER===") else ""
        val dockerRaw = afterDocker.substringBefore("===PORTS===")
        val portsRaw = if (afterDocker.contains("===PORTS===")) afterDocker.substringAfter("===PORTS===") else ""

        val nginxSites = parseNginxConfig(nginxRaw, hostIp)
        val caddySites = parseCaddyConfig(caddyRaw, hostIp)

        val dockerSites = ArrayList<JSONObject>()
        val seenDocker = HashSet<String>()
        val ignoredDockerPorts = setOf(22, 53, 3306, 5432, 6379, 27017)
        for (c in parseJsonLines(dockerRaw)) {
            if (!c.optString("State").equals("running", ignoreCase = true)) continue
            val cName = c.optString("Names")
            val rawLabels = c.optString("Labels")
            if (rawLabels.isNotBlank()) {
                for (pair in rawLabels.split(',')) {
                    val eq = pair.indexOf('=')
                    if (eq <= 0) continue
                    val k = pair.substring(0, eq).trim()
                    val v = pair.substring(eq + 1).trim()
                    if (k.contains("traefik.http.routers") && k.endsWith(".rule")) {
                        for (hm in Regex("Host\\(`([^`]+)`\\)").findAll(v)) {
                            val h = hm.groupValues[1]
                            if (seenDocker.add("traefik:$h")) {
                                dockerSites.add(
                                    siteObj(h, "https://$h", "http://$h", 443, "https", "traefik", "container:$cName", true)
                                        .put("containerName", cName)
                                )
                            }
                        }
                    }
                }
            }
            val portsStr = c.optString("Ports")
            for (pm in Regex("(?:0\\.0\\.0\\.0|:::|\\[::]):(\\d+)->(\\d+)/tcp").findAll(portsStr)) {
                val hp = pm.groupValues[1].toIntOrNull() ?: continue
                if (ignoredDockerPorts.contains(hp)) continue
                if (seenDocker.add("port:$hp")) {
                    val proto = if (hp == 443 || hp == 8443 || hp == 9443) "https" else "http"
                    dockerSites.add(
                        siteObj(cName, "$proto://$hostIp:$hp", "$proto://$hostIp:$hp", hp, proto, "docker", "$cName (→ :${pm.groupValues[2]})", proto == "https")
                            .put("containerName", cName)
                    )
                }
            }
        }

        val knownPorts = HashSet<Int>()
        for (s in nginxSites) knownPorts.add(s.optInt("port"))
        for (s in caddySites) knownPorts.add(s.optInt("port"))
        for (s in dockerSites) knownPorts.add(s.optInt("port"))
        val ignoredSysPorts = setOf(22, 25, 53, 111, 3306, 5432, 6379, 27017, 5355)

        val portSites = ArrayList<JSONObject>()
        for (line in portsRaw.split('\n')) {
            val m = Regex("(?:0\\.0\\.0\\.0|\\*|\\[::]|:::):(\\d+)\\s").find(line) ?: continue
            val port = m.groupValues[1].toIntOrNull() ?: continue
            if (knownPorts.contains(port) || ignoredSysPorts.contains(port)) continue
            knownPorts.add(port)
            val proc = Regex("users:\\(\\(\"([^\"]+)\"").find(line)?.groupValues?.get(1) ?: "Service :$port"
            val proto = if (port == 443 || port == 8443 || port == 9443) "https" else "http"
            portSites.add(siteObj(proc, "$proto://$hostIp:$port", "$proto://$hostIp:$port", port, proto, "port", "process: $proc", proto == "https"))
        }

        val allSites = ArrayList<JSONObject>()
        val seenUrls = HashSet<String>()
        for (s in nginxSites + caddySites + dockerSites + portSites) {
            val key = "${s.optString("url")}|${s.optInt("port")}"
            if (seenUrls.add(key)) allSites.add(s)
        }

        val protoMap = detectPortProtocols(allSites.map { it.optInt("port") }, sessionId)
        val arr = JSONArray()
        for (s in allSites) {
            val probed = protoMap[s.optInt("port")]
            if (probed != null && probed.second > 0) {
                s.put("protocol", probed.first)
                s.put("ssl", probed.first == "https")
                s.put("httpCode", probed.second)
                s.put("url", s.optString("url").replace(Regex("^https?://"), "${probed.first}://"))
            }
            arr.put(s)
        }
        return okJson(JSONObject().put("sites", arr))
    }

    private fun handleSitesCheck(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val arr = body.optJSONArray("ports") ?: JSONArray()
        val ports = (0 until arr.length()).mapNotNull { arr.optInt(it).takeIf { p -> p > 0 } }
        val protoMap = detectPortProtocols(ports, getSessionId(req, body))
        val results = JSONObject()
        val details = JSONObject()
        for ((p, info) in protoMap) {
            results.put(p.toString(), info.second)
            details.put(p.toString(), JSONObject().put("protocol", info.first).put("code", info.second))
        }
        return okJson(JSONObject().put("results", results).put("details", details))
    }

    // --- Passwords Vault ---
    private fun sanitizePassword(obj: JSONObject): JSONObject = JSONObject()
        .put("id", obj.optString("id"))
        .put("siteName", obj.optString("siteName"))
        .put("siteUrl", obj.optString("siteUrl"))
        .put("username", obj.optString("username"))
        .put("note", obj.optString("note"))
        .put("updatedAt", obj.optString("updatedAt"))
        .put("hasPassword", obj.optString("password", "").isNotEmpty())

    private fun sanitizePasswordList(arr: JSONArray): JSONArray {
        val out = JSONArray()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.put(sanitizePassword(o))
        }
        return out
    }

    private fun sanitizeServer(obj: JSONObject): JSONObject = JSONObject()
        .put("id", obj.optString("id"))
        .put("name", obj.optString("name"))
        .put("host", obj.optString("host"))
        .put("host2", obj.optString("host2", ""))
        .put("port", obj.optInt("port", 22))
        .put("username", obj.optString("username"))
        .put("mac", obj.optString("mac", ""))
        .put("updatedAt", obj.optString("updatedAt"))
        .put("hasPassword", obj.optString("password", "").isNotEmpty())

    private fun sanitizeServerList(arr: JSONArray): JSONArray {
        val out = JSONArray()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            out.put(sanitizeServer(o))
        }
        return out
    }

    private fun handlePasswordsList(): HttpResponse =
        okJson(JSONObject().put("items", sanitizePasswordList(store.readPasswords())))

    private fun handlePasswordsExport(): HttpResponse {
        val items = store.readPasswords()
        val out = JSONArray()
        for (i in 0 until items.length()) {
            val o = items.optJSONObject(i) ?: continue
            val id = o.optString("id")
            out.put(
                JSONObject()
                    .put("id", id)
                    .put("siteName", o.optString("siteName"))
                    .put("siteUrl", o.optString("siteUrl"))
                    .put("username", o.optString("username"))
                    .put("password", store.decryptSecret(o.optString("password", ""), "password:$id"))
                    .put("note", o.optString("note"))
                    .put("updatedAt", o.optString("updatedAt"))
            )
        }
        store.recordLog("warn", "vault", "Explicit password export requested (${out.length()} entries)")
        return okJson(JSONObject().put("items", out))
    }

    private fun handlePasswordReveal(id: String): HttpResponse {
        val items = store.readPasswords()
        for (i in 0 until items.length()) {
            val o = items.optJSONObject(i) ?: continue
            if (o.optString("id") == id) {
                val plain = store.decryptSecret(o.optString("password", ""), "password:$id")
                return okJson(JSONObject().put("id", id).put("password", plain))
            }
        }
        return errJson(404, "Запись не найдена")
    }

    private fun handlePasswordsCreate(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val siteName = body.optString("siteName").trim()
        val username = body.optString("username").trim()
        val password = body.optString("password")
        if (siteName.isEmpty() || username.isEmpty() || password.isEmpty()) {
            return errJson(400, "Укажите сайт, логин и пароль")
        }
        val id = newId()
        val entry = JSONObject()
            .put("id", id)
            .put("siteName", siteName)
            .put("siteUrl", body.optString("siteUrl").trim())
            .put("username", username)
            .put("password", store.encryptSecret(password, "password:$id"))
            .put("note", body.optString("note").trim())
            .put("updatedAt", nowIso())

        val old = store.readPasswords()
        val updated = JSONArray().apply {
            put(entry)
            for (i in 0 until old.length()) put(old.get(i))
        }
        store.writePasswords(updated)
        return okJson(JSONObject().put("item", sanitizePassword(entry)))
    }

    private fun handlePasswordsUpdate(req: HttpRequest, id: String): HttpResponse {
        val body = parseBody(req)
        val items = store.readPasswords()
        for (i in 0 until items.length()) {
            val obj = items.optJSONObject(i) ?: continue
            if (obj.optString("id") == id) {
                if (body.has("siteName")) obj.put("siteName", body.optString("siteName").trim())
                if (body.has("siteUrl")) obj.put("siteUrl", body.optString("siteUrl").trim())
                if (body.has("username")) obj.put("username", body.optString("username").trim())
                if (body.has("password")) {
                    val pw = body.optString("password")
                    if (pw.isNotEmpty()) obj.put("password", store.encryptSecret(pw, "password:$id"))
                }
                if (body.has("note")) obj.put("note", body.optString("note").trim())
                obj.put("updatedAt", nowIso())
                store.writePasswords(items)
                return okJson(JSONObject().put("item", sanitizePassword(obj)))
            }
        }
        return errJson(404, "Запись не найдена")
    }

    private fun handlePasswordsDelete(id: String): HttpResponse {
        val old = store.readPasswords()
        val next = JSONArray()
        for (i in 0 until old.length()) {
            val obj = old.optJSONObject(i) ?: continue
            if (obj.optString("id") != id) next.put(obj)
        }
        store.writePasswords(next)
        return okJson(JSONObject())
    }

    private fun handlePasswordsImport(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val incoming = body.optJSONArray("items") ?: JSONArray()
        if (incoming.length() == 0) return errJson(400, "Файл не содержит записей паролей")

        val existing = store.readPasswords()
        val seen = HashSet<String>()
        for (i in 0 until existing.length()) {
            val o = existing.optJSONObject(i) ?: continue
            seen.add("${o.optString("siteName")}|${o.optString("username")}")
        }
        var added = 0
        for (i in 0 until incoming.length()) {
            val raw = incoming.optJSONObject(i) ?: continue
            val sn = raw.optString("siteName").trim()
            val un = raw.optString("username").trim()
            val pw = raw.optString("password")
            if (sn.isEmpty() || un.isEmpty() || pw.isEmpty()) continue
            val key = "$sn|$un"
            if (!seen.add(key)) continue
            val id = newId()
            existing.put(
                JSONObject()
                    .put("id", id)
                    .put("siteName", sn)
                    .put("siteUrl", raw.optString("siteUrl").trim())
                    .put("username", un)
                    .put("password", store.encryptSecret(pw, "password:$id"))
                    .put("note", raw.optString("note").trim())
                    .put("updatedAt", raw.optString("updatedAt").ifBlank { nowIso() })
            )
            added++
        }
        store.writePasswords(existing)
        return okJson(
            JSONObject()
                .put("added", added)
                .put("total", existing.length())
                .put("items", sanitizePasswordList(existing))
        )
    }

    // --- Saved Servers ---
    private fun handleServersList(): HttpResponse {
        val data = store.readServers()
        return okJson(
            JSONObject()
                .put("activeId", if (data.isNull("activeId")) JSONObject.NULL else data.opt("activeId"))
                .put("items", sanitizeServerList(data.optJSONArray("items") ?: JSONArray()))
        )
    }

    private fun handleServersSave(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val host = body.optString("host").trim()
        val hasHost2 = body.has("host2")
        val host2 = if (hasHost2) body.optString("host2", "").trim() else ""
        val username = body.optString("username").trim()
        if (host.isEmpty() || username.isEmpty()) return errJson(400, "Укажите хост/IP и пользователя")
        val port = body.optInt("port", 22).let { if (it > 0) it else 22 }
        val name = body.optString("name").trim().ifEmpty { "$username@$host" }
        val password = body.optString("password", "")
        val clearPassword = body.optBoolean("clearPassword", false)
        val hasMac = body.has("mac")
        val cleanMac: String? = if (hasMac) {
            val rawMac = body.optString("mac", "").trim()
            if (rawMac.isEmpty()) "" else normalizeMac(rawMac) ?: return errJson(400, "Некорректный MAC-адрес (пример: AA:BB:CC:DD:EE:FF)")
        } else null
        val id = body.optString("id").trim()
        val setActive = if (body.has("setActive")) body.optBoolean("setActive", true) else true

        val data = store.readServers()
        val items = data.optJSONArray("items") ?: JSONArray()
        var found: JSONObject? = null
        for (i in 0 until items.length()) {
            val s = items.optJSONObject(i) ?: continue
            if (id.isNotEmpty() && s.optString("id") == id) {
                found = s
                break
            }
            if (id.isEmpty() && s.optString("host") == host && s.optString("host2", "") == host2 && s.optInt("port") == port && s.optString("username") == username) {
                found = s
                break
            }
        }

        val item = if (found != null) {
            val foundId = found.optString("id")
            found.put("name", name)
                .put("host", host)
                .put("port", port)
                .put("username", username)
                .put("updatedAt", nowIso())
            if (hasHost2) found.put("host2", host2)
            if (clearPassword) found.put("password", "")
            else if (password.isNotEmpty()) found.put("password", store.encryptSecret(password, "server:$foundId"))
            if (cleanMac != null) found.put("mac", cleanMac)
            found
        } else {
            val createdId = newId()
            val created = JSONObject()
                .put("id", createdId)
                .put("name", name)
                .put("host", host)
                .put("host2", host2)
                .put("port", port)
                .put("username", username)
                .put("password", if (password.isNotEmpty()) store.encryptSecret(password, "server:$createdId") else "")
                .put("mac", cleanMac ?: "")
                .put("updatedAt", nowIso())
            val next = JSONArray().apply {
                put(created)
                for (i in 0 until items.length()) put(items.get(i))
            }
            data.put("items", next)
            created
        }

        if (setActive) data.put("activeId", item.optString("id"))
        store.writeServers(data)
        return okJson(
            JSONObject()
                .put("item", sanitizeServer(item))
                .put("activeId", data.opt("activeId"))
                .put("items", sanitizeServerList(data.optJSONArray("items") ?: JSONArray()))
        )
    }

    private fun handleServersDelete(id: String): HttpResponse {
        val data = store.readServers()
        val items = data.optJSONArray("items") ?: JSONArray()
        val next = JSONArray()
        for (i in 0 until items.length()) {
            val s = items.optJSONObject(i) ?: continue
            if (s.optString("id") != id) next.put(s)
        }
        data.put("items", next)
        if (data.optString("activeId") == id) {
            val firstId = next.optJSONObject(0)?.optString("id")
            data.put("activeId", firstId ?: JSONObject.NULL)
        }
        store.writeServers(data)
        return okJson(JSONObject().put("activeId", data.opt("activeId")).put("items", sanitizeServerList(next)))
    }

    private fun handleServersImport(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val incoming = body.optJSONArray("items") ?: JSONArray()
        if (incoming.length() == 0) return errJson(400, "Файл не содержит серверов")

        val data = store.readServers()
        val items = data.optJSONArray("items") ?: JSONArray()
        val seen = HashSet<String>()
        for (i in 0 until items.length()) {
            val s = items.optJSONObject(i) ?: continue
            seen.add("${s.optString("host")}|${s.optString("host2", "")}|${s.optInt("port", 22)}|${s.optString("username")}")
        }
        var added = 0
        for (i in 0 until incoming.length()) {
            val raw = incoming.optJSONObject(i) ?: continue
            val h = raw.optString("host").trim()
            val h2 = raw.optString("host2", "").trim()
            val u = raw.optString("username").trim()
            if (h.isEmpty() || u.isEmpty()) continue
            val p = raw.optInt("port", 22).let { if (it > 0) it else 22 }
            if (!seen.add("$h|$h2|$p|$u")) continue
            val macNorm = normalizeMac(raw.optString("mac", "")) ?: ""
            val createdId = newId()
            val rawPass = raw.optString("password", "")
            items.put(
                JSONObject()
                    .put("id", createdId)
                    .put("name", raw.optString("name").trim().ifEmpty { "$u@$h" })
                    .put("host", h)
                    .put("host2", h2)
                    .put("port", p)
                    .put("username", u)
                    .put("password", if (rawPass.isNotEmpty()) store.encryptSecret(rawPass, "server:$createdId") else "")
                    .put("mac", macNorm)
                    .put("updatedAt", raw.optString("updatedAt").ifBlank { nowIso() })
            )
            added++
        }
        data.put("items", items)
        if (data.isNull("activeId") && items.length() > 0) {
            data.put("activeId", items.getJSONObject(0).optString("id"))
        }
        store.writeServers(data)
        return okJson(
            JSONObject()
                .put("added", added)
                .put("total", items.length())
                .put("activeId", data.opt("activeId"))
                .put("items", sanitizeServerList(items))
        )
    }

    private fun handleServersReorder(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val idsArr = body.optJSONArray("ids") ?: JSONArray()
        if (idsArr.length() == 0) return errJson(400, "Не передан порядок серверов")
        val data = store.readServers()
        val items = data.optJSONArray("items") ?: JSONArray()
        val byId = LinkedHashMap<String, JSONObject>()
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val id = item.optString("id")
            if (id.isNotEmpty()) byId[id] = item
        }
        val next = JSONArray()
        val used = HashSet<String>()
        for (i in 0 until idsArr.length()) {
            val id = idsArr.optString(i)
            val item = byId[id]
            if (item != null && used.add(id)) {
                next.put(item)
            }
        }
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val id = item.optString("id")
            if (!used.contains(id)) next.put(item)
        }
        data.put("items", next)
        store.writeServers(data)
        return okJson(JSONObject().put("activeId", data.opt("activeId")).put("items", sanitizeServerList(next)))
    }

    // --- Wake-on-LAN (WoL) ---
    private fun normalizeMac(raw: String?): String? {
        val cleaned = (raw ?: "").trim().replace(Regex("[:\\-.\\s]"), "").lowercase(Locale.US)
        if (cleaned.isEmpty()) return ""
        if (!Regex("^[0-9a-f]{12}$").matches(cleaned)) return null
        if (cleaned == "000000000000" || cleaned == "ffffffffffff") return null
        return cleaned.chunked(2).joinToString(":")
    }

    private fun buildWolPacket(mac: String): ByteArray {
        val norm = normalizeMac(mac)
        require(!norm.isNullOrEmpty()) { "Некорректный MAC-адрес" }
        val hex = norm.replace(":", "")
        val macBytes = ByteArray(6) { idx ->
            hex.substring(idx * 2, idx * 2 + 2).toInt(16).toByte()
        }
        val packet = ByteArray(102)
        for (i in 0 until 6) packet[i] = 0xFF.toByte()
        for (i in 0 until 16) {
            System.arraycopy(macBytes, 0, packet, 6 + i * 6, 6)
        }
        return packet
    }

    private fun sendWolMagicPacket(mac: String, broadcastOverride: String = "", portOverride: Int = 0): Pair<Int, List<String>> {
        val packet = buildWolPacket(mac)
        val ports = ArrayList<Int>().apply {
            add(9)
            add(7)
            if (portOverride in 1..65535 && portOverride != 9 && portOverride != 7) add(portOverride)
        }
        val cleanOverride = broadcastOverride.trim()
        val sentTargets = LinkedHashSet<String>()
        var sentCount = 0

        try {
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces != null && ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                val up = try { iface.isUp && !iface.isLoopback } catch (_: Exception) { false }
                if (!up) continue
                for (ifAddr in iface.interfaceAddresses) {
                    val addr = ifAddr.address
                    if (addr !is Inet4Address || addr.isLoopbackAddress || addr.isLinkLocalAddress) continue
                    val targets = LinkedHashSet<InetAddress>()
                    ifAddr.broadcast?.let { targets.add(it) }
                    targets.add(InetAddress.getByName("255.255.255.255"))
                    if (cleanOverride.isNotEmpty()) {
                        try { targets.add(InetAddress.getByName(cleanOverride)) } catch (_: Exception) {}
                    }
                    for (target in targets) {
                        for (port in ports) {
                            try {
                                DatagramSocket(0, addr).use { sock ->
                                    sock.broadcast = true
                                    sock.send(DatagramPacket(packet, packet.size, target, port))
                                    sentCount++
                                    sentTargets.add("${target.hostAddress}:$port")
                                }
                            } catch (_: Exception) {}
                        }
                    }
                }
            }
        } catch (_: Exception) {}

        if (sentCount == 0) {
            val fallbackTargets = LinkedHashSet<String>()
            if (cleanOverride.isNotEmpty()) fallbackTargets.add(cleanOverride)
            fallbackTargets.add("255.255.255.255")
            for (targetStr in fallbackTargets) {
                for (port in ports) {
                    try {
                        val target = InetAddress.getByName(targetStr)
                        DatagramSocket().use { sock ->
                            sock.broadcast = true
                            sock.send(DatagramPacket(packet, packet.size, target, port))
                            sentCount++
                            sentTargets.add("${target.hostAddress}:$port")
                        }
                    } catch (_: Exception) {}
                }
            }
        }

        if (sentCount == 0) {
            throw RuntimeException("Не удалось отправить Wake-on-LAN пакет ни через один сетевой интерфейс")
        }
        return Pair(sentCount, sentTargets.toList())
    }

    private fun handleWolDetect(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val sessionId = getSessionId(req, body)
        val session = ssh.getSession(sessionId)
        if (!session.connected || session.session?.isConnected != true) {
            return errJson(404, "Подключитесь по SSH для автоопределения MAC или укажите MAC вручную")
        }

        val targetHost = body.optString("host").trim().ifEmpty { session.host }
        val safeHost = targetHost.replace(Regex("[^a-zA-Z0-9._:-]"), "")
        val cmd = listOf(
            "HOST=\"$safeHost\"",
            "is_virt() { case \"\$1\" in lo|docker*|br-*|veth*|tun*|tap*|wg*|virbr*|tailscale*) return 0;; *) return 1;; esac; }",
            "IFACE=\"\"",
            "if [ -n \"\$HOST\" ] && command -v ip >/dev/null 2>&1; then IFACE=\$(ip -o -4 addr show 2>/dev/null | awk -v h=\"\$HOST/\" 'index(\$0, h){print \$2; exit}'); fi",
            "if [ -n \"\$IFACE\" ] && is_virt \"\$IFACE\"; then IFACE=\"\"; fi",
            "if [ -z \"\$IFACE\" ] && command -v ip >/dev/null 2>&1; then CAND=\$(ip -o route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if(\$i==\"dev\"){print \$(i+1); exit}}'); if [ -n \"\$CAND\" ] && ! is_virt \"\$CAND\"; then IFACE=\"\$CAND\"; fi; fi",
            "if [ -z \"\$IFACE\" ]; then for p in /sys/class/net/*; do n=\${p##*/}; is_virt \"\$n\" && continue; [ -e \"\$p/device\" ] || continue; state=\$(cat \"\$p/operstate\" 2>/dev/null); addr=\$(cat \"\$p/address\" 2>/dev/null); case \"\$addr\" in \"\"|00:00:00:00:00:00) continue;; esac; IFACE=\"\$n\"; [ \"\$state\" = \"up\" ] && break; done; fi",
            "if [ -z \"\$IFACE\" ]; then for p in /sys/class/net/*; do n=\${p##*/}; is_virt \"\$n\" && continue; addr=\$(cat \"\$p/address\" 2>/dev/null); case \"\$addr\" in \"\"|00:00:00:00:00:00) continue;; esac; IFACE=\"\$n\"; break; done; fi",
            "MAC=\"\"",
            "if [ -n \"\$IFACE\" ] && [ -r \"/sys/class/net/\$IFACE/address\" ]; then MAC=\$(cat \"/sys/class/net/\$IFACE/address\" 2>/dev/null); fi",
            "echo \"IFACE=\$IFACE\"",
            "echo \"MAC=\$MAC\""
        ).joinToString("; ")

        val out = ssh.exec(cmd, 8000, sessionId)
        var iface = ""
        var macRaw = ""
        for (line in out.stdout.split('\n')) {
            if (line.startsWith("IFACE=")) iface = line.removePrefix("IFACE=").trim()
            else if (line.startsWith("MAC=")) macRaw = line.removePrefix("MAC=").trim()
        }
        val normMac = normalizeMac(macRaw)
        if (normMac.isNullOrEmpty()) {
            return errJson(404, "Не удалось определить MAC-адрес на сервере")
        }

        val save = if (body.has("save")) body.optBoolean("save", true) else true
        val serverId = body.optString("serverId").trim()
        val cleanPort = body.optInt("port", session.port).let { if (it > 0) it else 22 }
        val cleanUser = body.optString("username").trim().ifEmpty { session.username }

        val data = store.readServers()
        val items = data.optJSONArray("items") ?: JSONArray()
        var savedItem: JSONObject? = null
        if (save) {
            var found: JSONObject? = null
            if (serverId.isNotEmpty()) {
                for (i in 0 until items.length()) {
                    val s = items.optJSONObject(i) ?: continue
                    if (s.optString("id") == serverId) { found = s; break }
                }
            }
            if (found == null && targetHost.isNotEmpty() && cleanUser.isNotEmpty()) {
                for (i in 0 until items.length()) {
                    val s = items.optJSONObject(i) ?: continue
                    if ((s.optString("host") == targetHost || s.optString("host2") == targetHost) && s.optInt("port", 22) == cleanPort && s.optString("username") == cleanUser) {
                        found = s
                        break
                    }
                }
            }
            if (found == null && targetHost.isNotEmpty()) {
                val matches = ArrayList<JSONObject>()
                for (i in 0 until items.length()) {
                    val s = items.optJSONObject(i) ?: continue
                    if (s.optString("host") == targetHost || s.optString("host2") == targetHost) matches.add(s)
                }
                if (matches.size == 1) found = matches[0]
            }
            if (found != null) {
                found.put("mac", normMac).put("updatedAt", nowIso())
                store.writeServers(data)
                savedItem = found
            }
        }

        store.recordLog("info", "wol", "Detected MAC $normMac via ssh${if (iface.isNotEmpty()) " ($iface)" else ""}")
        return okJson(
            JSONObject()
                .put("mac", normMac)
                .put("iface", iface)
                .put("source", "ssh")
                .put("saved", savedItem != null)
                .put("item", savedItem?.let { sanitizeServer(it) } ?: JSONObject.NULL)
                .put("items", sanitizeServerList(items))
        )
    }

    private fun normalizeWolDeviceSettings(raw: JSONObject?): JSONObject {
        val obj = raw ?: JSONObject()
        val rawMode = obj.optString("mode", "auto").lowercase(Locale.US)
        val mode = if (rawMode in listOf("auto", "wemos", "local")) rawMode else "auto"
        val rawPort = obj.optInt("port", 80)
        val port = if (rawPort in 1..65535) rawPort else 80
        return JSONObject()
            .put("enabled", obj.optBoolean("enabled", false))
            .put("mode", mode)
            .put("ip1", obj.optString("ip1", "").trim())
            .put("ip2", obj.optString("ip2", "").trim())
            .put("port", port)
            .put("token", obj.optString("token", "").trim())
            .put("lastActiveIp", obj.optString("lastActiveIp", "").trim())
    }

    private fun formatWemosBaseUrl(ip: String, port: Int): String {
        val clean = ip.trim().replace(Regex("^https?://", RegexOption.IGNORE_CASE), "").trimEnd('/')
        if (clean.isEmpty()) return ""
        return if (clean.contains(":")) "http://$clean" else if (port == 80) "http://$clean" else "http://$clean:$port"
    }

    private fun probeSingleWemosIp(ip: String, port: Int, token: String, timeoutMs: Int = 2000): JSONObject {
        val cleanIp = ip.trim()
        val baseUrl = formatWemosBaseUrl(cleanIp, port)
        if (baseUrl.isEmpty()) {
            return JSONObject().put("ok", false).put("ip", "").put("latencyMs", JSONObject.NULL).put("error", "Не задан IP").put("data", JSONObject.NULL)
        }
        val started = System.currentTimeMillis()
        return try {
            val conn = (URL("$baseUrl/status").openConnection() as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = "GET"
                if (token.isNotEmpty()) setRequestProperty("X-Wol-Token", token)
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            conn.disconnect()
            val parsed = try { JSONObject(text) } catch (_: Exception) { null }
            val ok = code in 200..299 && parsed != null && parsed.optBoolean("ok", true)
            val elapsed = (System.currentTimeMillis() - started).toInt()
            JSONObject()
                .put("ok", ok)
                .put("ip", cleanIp)
                .put("latencyMs", elapsed)
                .put("error", if (ok) "" else (parsed?.optString("error")?.ifBlank { "HTTP $code" } ?: "HTTP $code"))
                .put("data", parsed ?: JSONObject.NULL)
        } catch (err: Exception) {
            val elapsed = (System.currentTimeMillis() - started).toInt()
            JSONObject()
                .put("ok", false)
                .put("ip", cleanIp)
                .put("latencyMs", elapsed)
                .put("error", err.message ?: "Нет ответа")
                .put("data", JSONObject.NULL)
        }
    }

    private fun probeWemosDevice(cfgInput: JSONObject?, timeoutMs: Int = 2000): JSONObject {
        val settings = store.readSettings()
        val cfg = normalizeWolDeviceSettings(cfgInput ?: settings.optJSONObject("wolDevice"))
        val ip1 = cfg.optString("ip1")
        val ip2 = cfg.optString("ip2")
        val port = cfg.optInt("port", 80)
        val token = cfg.optString("token")

        val tasks = ArrayList<Pair<String, String>>()
        if (ip1.isNotEmpty()) tasks.add("ip1" to ip1)
        if (ip2.isNotEmpty() && ip2 != ip1) tasks.add("ip2" to ip2)

        val probes = JSONObject().put("ip1", JSONObject.NULL).put("ip2", JSONObject.NULL)
        if (tasks.isNotEmpty()) {
            val latch = CountDownLatch(tasks.size)
            for ((slot, ip) in tasks) {
                thread(name = "wemos-probe-$slot") {
                    try {
                        val r = probeSingleWemosIp(ip, port, token, timeoutMs)
                        synchronized(probes) { probes.put(slot, r) }
                    } finally {
                        latch.countDown()
                    }
                }
            }
            try { latch.await((timeoutMs + 400).toLong(), TimeUnit.MILLISECONDS) } catch (_: InterruptedException) {}
        }

        val p1 = probes.optJSONObject("ip1")
        val p2 = probes.optJSONObject("ip2")
        val winner = when {
            p1 != null && p1.optBoolean("ok") -> "ip1" to p1
            p2 != null && p2.optBoolean("ok") -> "ip2" to p2
            else -> null
        }

        return JSONObject()
            .put("cfg", cfg)
            .put("reachable", winner != null)
            .put("activeIp", winner?.second?.optString("ip") ?: JSONObject.NULL)
            .put("activeSlot", winner?.first ?: JSONObject.NULL)
            .put("latencyMs", winner?.second?.opt("latencyMs") ?: JSONObject.NULL)
            .put("status", winner?.second?.opt("data") ?: JSONObject.NULL)
            .put("probes", probes)
    }

    private fun sendWolViaWemos(mac: String, broadcastOverride: String, portOverride: Int, cfgInput: JSONObject): JSONObject {
        val probe = probeWemosDevice(cfgInput, 2000)
        val activeIp = if (probe.isNull("activeIp")) "" else probe.optString("activeIp")
        if (!probe.optBoolean("reachable") || activeIp.isEmpty()) {
            val probes = probe.optJSONObject("probes")
            val reasons = listOf("ip1", "ip2")
                .mapNotNull { probes?.optJSONObject(it) }
                .joinToString("; ") { "${it.optString("ip")}: ${it.optString("error")}" }
            throw RuntimeException(if (reasons.isNotEmpty()) "Wemos недоступен ($reasons)" else "Укажите IP1 или IP2 для Wemos D1 Mini")
        }

        val cfg = probe.getJSONObject("cfg")
        val baseUrl = formatWemosBaseUrl(activeIp, cfg.optInt("port", 80))
        val sb = StringBuilder("$baseUrl/wake?mac=").append(URLEncoder.encode(mac, "UTF-8"))
        if (broadcastOverride.isNotEmpty()) sb.append("&broadcast=").append(URLEncoder.encode(broadcastOverride, "UTF-8"))
        if (portOverride in 1..65535) sb.append("&port=").append(portOverride)
        val token = cfg.optString("token")

        val conn = (URL(sb.toString()).openConnection() as HttpURLConnection).apply {
            connectTimeout = 4000
            readTimeout = 4000
            requestMethod = "GET"
            if (token.isNotEmpty()) setRequestProperty("X-Wol-Token", token)
        }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        conn.disconnect()
        val json = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
        if (code !in 200..299 || !json.optBoolean("ok")) {
            throw RuntimeException(json.optString("error").ifBlank { "Wemos /wake HTTP $code" })
        }

        val bcast = json.optString("broadcast", "")
        val targetStr = if (bcast.isNotEmpty()) "$activeIp → $bcast" else activeIp
        return JSONObject()
            .put("mac", mac)
            .put("via", "wemos")
            .put("deviceIp", activeIp)
            .put("activeSlot", probe.opt("activeSlot"))
            .put("latencyMs", probe.opt("latencyMs"))
            .put("lanIp", json.optString("lanIp", probe.optJSONObject("status")?.optString("lanIp", "") ?: ""))
            .put("broadcast", bcast)
            .put("sentCount", json.optInt("sent", 3))
            .put("targets", JSONArray().put(targetStr))
    }

    private fun handleWolDeviceProbe(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val settings = store.readSettings()
        val merged = normalizeWolDeviceSettings(settings.optJSONObject("wolDevice"))
        if (body.has("ip1")) merged.put("ip1", body.optString("ip1", "").trim())
        if (body.has("ip2")) merged.put("ip2", body.optString("ip2", "").trim())
        if (body.has("port")) {
            val p = body.optInt("port", 80)
            merged.put("port", if (p in 1..65535) p else 80)
        }
        if (body.has("token")) merged.put("token", body.optString("token", "").trim())
        if (body.has("enabled")) merged.put("enabled", body.optBoolean("enabled", false))
        if (body.has("mode")) merged.put("mode", body.optString("mode", "auto"))

        val probe = probeWemosDevice(merged, 2200)
        val activeIp = if (probe.isNull("activeIp")) "" else probe.optString("activeIp")
        val saveFlag = !body.has("save") || body.optBoolean("save", true)
        if (activeIp.isNotEmpty() && saveFlag && settings.has("wolDevice")) {
            val updatedDev = normalizeWolDeviceSettings(settings.optJSONObject("wolDevice"))
            updatedDev.put("lastActiveIp", activeIp)
            settings.put("wolDevice", updatedDev)
            store.writeSettings(settings)
        }
        return okJson(
            JSONObject()
                .put("reachable", probe.optBoolean("reachable"))
                .put("activeIp", probe.opt("activeIp"))
                .put("activeSlot", probe.opt("activeSlot"))
                .put("latencyMs", probe.opt("latencyMs"))
                .put("status", probe.opt("status"))
                .put("probes", probe.opt("probes"))
        )
    }

    private fun handleWolWake(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        var rawMac = body.optString("mac").trim()
        val serverId = body.optString("serverId").trim()
        if (rawMac.isEmpty() && serverId.isNotEmpty()) {
            val items = store.readServers().optJSONArray("items") ?: JSONArray()
            for (i in 0 until items.length()) {
                val s = items.optJSONObject(i) ?: continue
                if (s.optString("id") == serverId) {
                    rawMac = s.optString("mac").trim()
                    break
                }
            }
        }
        if (rawMac.isEmpty()) return errJson(400, "Укажите MAC-адрес сервера")
        val cleanMac = normalizeMac(rawMac) ?: return errJson(400, "Некорректный MAC-адрес (пример: AA:BB:CC:DD:EE:FF)")

        val broadcast = body.optString("broadcast", "").trim()
        val port = body.optInt("port", 0)
        val settings = store.readSettings()
        val wolCfg = normalizeWolDeviceSettings(settings.optJSONObject("wolDevice"))
        val reqMethod = body.optString("method", "").lowercase(Locale.US)
        val useMode = if (reqMethod in listOf("auto", "wemos", "local")) {
            reqMethod
        } else if (wolCfg.optBoolean("enabled")) {
            wolCfg.optString("mode", "auto")
        } else {
            "local"
        }

        var wemosError = ""
        val hasWemosIps = wolCfg.optString("ip1").isNotEmpty() || wolCfg.optString("ip2").isNotEmpty()
        if (useMode == "wemos" || (useMode == "auto" && wolCfg.optBoolean("enabled") && hasWemosIps)) {
            try {
                val res = sendWolViaWemos(cleanMac, broadcast, port, wolCfg)
                val usedIp = res.optString("deviceIp", "")
                if (usedIp.isNotEmpty() && settings.has("wolDevice") && wolCfg.optString("lastActiveIp") != usedIp) {
                    val updatedDev = normalizeWolDeviceSettings(settings.optJSONObject("wolDevice"))
                    updatedDev.put("lastActiveIp", usedIp)
                    settings.put("wolDevice", updatedDev)
                    store.writeSettings(settings)
                }
                store.recordLog("info", "wol", "Sent WoL via Wemos ($usedIp) to $cleanMac")
                return okJson(res)
            } catch (err: Exception) {
                wemosError = err.message ?: "Wemos unreachable"
                if (useMode == "wemos") {
                    store.recordLog("error", "wol", "Wemos WoL failed: $wemosError")
                    return errJson(400, wemosError)
                }
            }
        }

        val (sentCount, targets) = sendWolMagicPacket(cleanMac, broadcast, port)
        store.recordLog("info", "wol", "Sent WoL magic packet to $cleanMac ($sentCount packets${if (wemosError.isNotEmpty()) "; fallback from Wemos: $wemosError" else ""})")

        val targetsArr = JSONArray()
        for (t in targets) targetsArr.put(t)
        return okJson(
            JSONObject()
                .put("via", "local")
                .put("wemosFallback", wemosError.isNotEmpty())
                .put("wemosError", wemosError)
                .put("mac", cleanMac)
                .put("sentCount", sentCount)
                .put("targets", targetsArr)
        )
    }

    private fun handleSettingsSave(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val current = store.readSettings()
        val keys = body.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            current.put(k, body.get(k))
        }
        store.writeSettings(current)
        return okJson(JSONObject().put("settings", current))
    }

    // --- SFTP File Manager ---
    private fun handleSftpList(req: HttpRequest): HttpResponse {
        val sessionId = getSessionId(req)
        var targetPath = req.query["path"]?.trim() ?: ""
        if (targetPath.isEmpty()) {
            val homeOut = ssh.exec("echo \"\$HOME\"", 10000, sessionId).stdout.trim()
            targetPath = homeOut.ifEmpty { "/" }
        }
        val finalPath = targetPath
        val items = ssh.withSftp(sessionId) { sftp ->
            @Suppress("UNCHECKED_CAST")
            val entries = sftp.ls(finalPath) as Vector<ChannelSftp.LsEntry>
            val list = ArrayList<JSONObject>()
            for (e in entries) {
                if (e.filename == "." || e.filename == "..") continue
                val isDir = e.attrs.isDir
                list.add(
                    JSONObject()
                        .put("name", e.filename)
                        .put("type", if (isDir) "dir" else "file")
                        .put("size", e.attrs.size)
                        .put("mtime", e.attrs.mTime)
                )
            }
            list.sortWith(compareBy<JSONObject>({ it.optString("type") != "dir" }, { it.optString("name") }))
            JSONArray().apply { list.forEach { put(it) } }
        }
        return okJson(JSONObject().put("path", finalPath).put("items", items))
    }

    private fun handleSftpRead(req: HttpRequest): HttpResponse {
        val filePath = req.query["path"]?.trim() ?: ""
        if (filePath.isEmpty()) return errJson(400, "Не указан путь")
        val content = ssh.withSftp(getSessionId(req)) { sftp ->
            val attrs = sftp.stat(filePath)
            if (attrs.size > 1024L * 1024L) {
                throw IllegalArgumentException("Файл больше 1 МБ — используйте скачивание")
            }
            sftp.get(filePath).use { it.readBytes().toString(Charsets.UTF_8) }
        }
        return okJson(JSONObject().put("path", filePath).put("content", content))
    }

    private fun handleSftpWrite(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val filePath = body.optString("path").trim()
        if (filePath.isEmpty()) return errJson(400, "Не указан путь")
        val content = body.optString("content", "")
        ssh.withSftp(getSessionId(req, body)) { sftp ->
            ByteArrayInputStream(content.toByteArray(Charsets.UTF_8)).use { inp ->
                sftp.put(inp, filePath)
            }
        }
        return okJson(JSONObject())
    }

    private fun handleSftpDownload(req: HttpRequest): HttpResponse {
        val filePath = req.query["path"]?.trim() ?: ""
        if (filePath.isEmpty()) return errJson(400, "Path required")
        val bytes = ssh.withSftp(getSessionId(req)) { sftp ->
            val out = ByteArrayOutputStream()
            sftp.get(filePath).use { it.copyTo(out) }
            out.toByteArray()
        }
        val filename = filePath.substringAfterLast('/')
        val encoded = URLEncoder.encode(filename, "UTF-8").replace("+", "%20")
        return HttpResponse.bytes(
            200,
            "application/octet-stream",
            bytes,
            mapOf("Content-Disposition" to "attachment; filename=\"$encoded\"")
        )
    }

    private fun shellSingleQuote(str: String): String =
        "'" + str.replace("'", "'\\''") + "'"

    private fun normalizeDirPath(raw: String): String {
        if (raw.isEmpty() || raw.contains('\u0000')) return ""
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return ""
        if (trimmed == "/") return "/"
        return trimmed.trimEnd('/').ifEmpty { "/" }
    }

    private fun buildContentDisposition(filename: String): String {
        val clean = filename.replace(Regex("[\\r\\n\"]"), "_")
        val ascii = clean.replace(Regex("[^\\x20-\\x7E]"), "_").ifBlank { "archive" }
        val rfc5987 = URLEncoder.encode(clean, "UTF-8").replace("+", "%20")
        return "attachment; filename=\"$ascii\"; filename*=UTF-8''$rfc5987"
    }

    private fun handleSftpDownloadDir(req: HttpRequest): HttpResponse {
        val sessionId = getSessionId(req)
        val cleanPath = normalizeDirPath(req.query["path"] ?: "")
        if (cleanPath.isEmpty()) return errJson(400, "Не указан путь к папке")

        val displayName = if (cleanPath == "/") "root" else cleanPath.substringAfterLast('/').ifBlank { "folder" }
        var archivePath = cleanPath
        try {
            ssh.withSftp(sessionId) { sftp ->
                val attrs = sftp.stat(cleanPath)
                if (!attrs.isDir) {
                    throw IllegalArgumentException("Указанный путь не является папкой")
                }
                val lattrs = sftp.lstat(cleanPath)
                if (lattrs.isLink) {
                    val real = normalizeDirPath(sftp.realpath(cleanPath))
                    if (real.isNotEmpty()) archivePath = real
                }
            }
        } catch (e: IllegalArgumentException) {
            return errJson(400, e.message ?: "Указанный путь не является папкой")
        }

        val detectRes = ssh.exec(
            "if command -v python3 >/dev/null 2>&1; then echo pyzip; elif command -v zip >/dev/null 2>&1; then echo zip; elif command -v tar >/dev/null 2>&1; then echo tar; else echo none; fi",
            5000,
            sessionId
        )
        val tool = detectRes.stdout.trim().split(Regex("\\s+")).firstOrNull() ?: "none"
        if (tool != "pyzip" && tool != "zip" && tool != "tar") {
            return errJson(500, "На сервере не найдены утилиты python3, zip или tar для создания архива")
        }

        val isRoot = archivePath == "/"
        val parentDir = if (isRoot) "/" else archivePath.substringBeforeLast('/').ifEmpty { "/" }
        val targetName = if (isRoot) "." else archivePath.substringAfterLast('/')
        val baseName = displayName.replace(Regex("[\\\\/]"), "_").ifBlank { "folder" }
        val isZip = tool == "pyzip" || tool == "zip"
        val filename = if (isZip) "$baseName.zip" else "$baseName.tar.gz"
        val contentType = if (isZip) "application/zip" else "application/gzip"
        val cmd = when (tool) {
            "pyzip" -> "python3 -c ${shellSingleQuote(SFTP_PYZIP_SCRIPT)} ${shellSingleQuote(parentDir)} ${shellSingleQuote(targetName)}"
            "zip" -> "LOC=\$(locale -a 2>/dev/null | grep -im1 -E \"^(c|en_us|ru_ru)\\.utf-?8\$\" || echo C.UTF-8); cd ${shellSingleQuote(parentDir)} && LC_ALL=\"\$LOC\" LANG=\"\$LOC\" zip -q -r - -- ${shellSingleQuote(targetName)}"
            else -> "tar -czf - -C ${shellSingleQuote(parentDir)} -- ${shellSingleQuote(targetName)}"
        }

        val maxBytes = 100 * 1024 * 1024
        val limitedOut = object : ByteArrayOutputStream() {
            override fun write(b: ByteArray, off: Int, len: Int) {
                if (size() + len > maxBytes) {
                    throw IllegalStateException("Архив превышает 100 МБ — используйте системное сохранение")
                }
                super.write(b, off, len)
            }
        }
        val (exitCode, stderr) = ssh.execStreamToOutput(cmd, limitedOut, sessionId)
        if (exitCode != 0 && limitedOut.size() == 0) {
            return errJson(500, stderr.trim().ifBlank { "Не удалось создать архив папки (exit $exitCode)" })
        }
        return HttpResponse.bytes(
            200,
            contentType,
            limitedOut.toByteArray(),
            mapOf(
                "Content-Disposition" to buildContentDisposition(filename),
                "X-Archive-Format" to if (isZip) "zip" else "tar"
            )
        )
    }

    private fun handleSftpDirSizes(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val sessionId = getSessionId(req, body)
        val cleanPath = normalizeDirPath(body.optString("path"))
        if (cleanPath.isEmpty()) return errJson(400, "Не указан путь к папке")

        val virtualRootDirs = setOf("proc", "sys", "dev", "run")
        val rawNames = body.optJSONArray("names")
        val seen = LinkedHashSet<String>()
        if (rawNames != null) {
            for (i in 0 until rawNames.length()) {
                val name = rawNames.optString(i, "")
                if (name.isEmpty() || name == "." || name == ".." || name.contains('/') || name.contains('\u0000')) continue
                if (cleanPath == "/" && virtualRootDirs.contains(name)) continue
                seen.add(name)
                if (seen.size >= 200) break
            }
        }
        val sizesObj = JSONObject()
        if (seen.isEmpty()) {
            return okJson(JSONObject().put("path", cleanPath).put("sizes", sizesObj))
        }

        val quotedNames = seen.joinToString(" ") { shellSingleQuote(it) }
        val cmd = listOf(
            "cd ${shellSingleQuote(cleanPath)} 2>/dev/null || exit 1",
            "if du -sb /dev/null >/dev/null 2>&1; then MODE=b; else MODE=k; fi",
            "echo \"MODE=\$MODE\"",
            "if command -v timeout >/dev/null 2>&1; then timeout 10 du -s\"\$MODE\" -- $quotedNames 2>/dev/null || true; else du -s\"\$MODE\" -- $quotedNames 2>/dev/null || true; fi"
        ).joinToString("; ")

        val out = ssh.exec(cmd, 13000, sessionId)
        var multiplier = 1024L
        for (line in out.stdout.lineSequence()) {
            when (line) {
                "MODE=b" -> multiplier = 1L
                "MODE=k" -> multiplier = 1024L
                else -> {
                    val tabIdx = line.indexOf('\t')
                    if (tabIdx > 0) {
                        val rawVal = line.substring(0, tabIdx).toLongOrNull()
                        val name = line.substring(tabIdx + 1)
                        if (rawVal != null && rawVal >= 0L) {
                            sizesObj.put(name, rawVal * multiplier)
                        }
                    }
                }
            }
        }
        return okJson(JSONObject().put("path", cleanPath).put("sizes", sizesObj))
    }

    private fun handleSftpMkdir(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val dirPath = body.optString("path").trim()
        if (dirPath.isEmpty()) return errJson(400, "Не указан путь")
        ssh.withSftp(getSessionId(req, body)) { sftp -> sftp.mkdir(dirPath) }
        return okJson(JSONObject())
    }

    private fun handleSftpDelete(req: HttpRequest): HttpResponse {
        val body = parseBody(req)
        val targetPath = body.optString("path").trim()
        val type = body.optString("type")
        if (targetPath.isEmpty()) return errJson(400, "Не указан путь")
        ssh.withSftp(getSessionId(req, body)) { sftp ->
            if (type == "dir") sftp.rmdir(targetPath) else sftp.rm(targetPath)
        }
        return okJson(JSONObject())
    }

    // --- Systemd Services ---
    private fun handleServicesList(req: HttpRequest): HttpResponse {
        val cmd = "systemctl list-units --type=service --all --no-pager --no-legend --plain 2>/dev/null | head -n 200"
        val stdout = ssh.exec(cmd, 15000, getSessionId(req)).stdout
        val arr = JSONArray()
        for (line in stdout.split('\n')) {
            val trimmed = line.trim()
            if (trimmed.isEmpty()) continue
            val parts = trimmed.split(Regex("\\s+"))
            if (parts.size < 4) continue
            arr.put(
                JSONObject()
                    .put("unit", parts[0].removeSuffix(".service"))
                    .put("load", parts[1])
                    .put("active", parts[2])
                    .put("sub", parts[3])
                    .put("description", parts.drop(4).joinToString(" "))
            )
        }
        return okJson(JSONObject().put("services", arr))
    }

    private fun handleServiceAction(req: HttpRequest, rawName: String, action: String): HttpResponse {
        val name = rawName.replace(Regex("[^a-zA-Z0-9_@.-]"), "")
        val allowed = setOf("start", "stop", "restart")
        if (!allowed.contains(action)) return errJson(400, "Недопустимое действие")
        val res = ssh.exec(
            "sudo -n systemctl $action $name.service 2>&1 || systemctl $action $name.service 2>&1",
            20000,
            getSessionId(req)
        )
        if (res.code != 0) {
            return errJson(400, res.stdout.ifBlank { res.stderr.ifBlank { "systemctl error (возможно нужен sudo без пароля)" } })
        }
        return okJson(JSONObject())
    }
}

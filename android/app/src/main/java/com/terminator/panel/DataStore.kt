package com.terminator.panel

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

data class DiagLogEntry(
    val ts: String,
    val level: String,
    val source: String,
    val message: String
)

class DataStore(context: Context) {
    val dataDir: File = File(context.filesDir, "data").apply { mkdirs() }
    val sshDir: File = File(context.filesDir, ".ssh").apply { mkdirs() }

    private val passwordsFile = File(dataDir, "passwords.json")
    private val serversFile = File(dataDir, "servers.json")
    private val settingsFile = File(dataDir, "settings.json")
    private val fileLock = Any()

    private val logs = ArrayList<DiagLogEntry>(80)
    private val logLock = Any()

    init {
        ensureFiles()
    }

    private fun ensureFiles() {
        synchronized(fileLock) {
            if (!dataDir.exists()) dataDir.mkdirs()
            if (!passwordsFile.exists()) passwordsFile.writeText("[]", Charsets.UTF_8)
            if (!serversFile.exists()) {
                val initObj = JSONObject().apply {
                    put("activeId", JSONObject.NULL)
                    put("items", JSONArray())
                }
                serversFile.writeText(initObj.toString(2), Charsets.UTF_8)
            }
            if (!settingsFile.exists()) settingsFile.writeText("{}", Charsets.UTF_8)
        }
    }

    fun readPasswords(): JSONArray = synchronized(fileLock) {
        ensureFiles()
        try {
            JSONArray(passwordsFile.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            JSONArray()
        }
    }

    fun writePasswords(items: JSONArray) = synchronized(fileLock) {
        ensureFiles()
        passwordsFile.writeText(items.toString(2), Charsets.UTF_8)
    }

    fun readServers(): JSONObject = synchronized(fileLock) {
        ensureFiles()
        try {
            val obj = JSONObject(serversFile.readText(Charsets.UTF_8))
            if (!obj.has("items") || obj.optJSONArray("items") == null) {
                obj.put("items", JSONArray())
            }
            obj
        } catch (_: Exception) {
            JSONObject().apply {
                put("activeId", JSONObject.NULL)
                put("items", JSONArray())
            }
        }
    }

    fun writeServers(data: JSONObject) = synchronized(fileLock) {
        ensureFiles()
        serversFile.writeText(data.toString(2), Charsets.UTF_8)
    }

    fun readSettings(): JSONObject = synchronized(fileLock) {
        ensureFiles()
        try {
            JSONObject(settingsFile.readText(Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
    }

    fun writeSettings(settings: JSONObject) = synchronized(fileLock) {
        ensureFiles()
        settingsFile.writeText(settings.toString(2), Charsets.UTF_8)
    }

    fun recordLog(level: String, source: String, message: String) {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val entry = DiagLogEntry(
            ts = fmt.format(Date()),
            level = level,
            source = source,
            message = message.take(500)
        )
        synchronized(logLock) {
            logs.add(entry)
            if (logs.size > 80) {
                logs.subList(0, logs.size - 80).clear()
            }
        }
    }

    fun getLogs(limit: Int = 50): List<DiagLogEntry> = synchronized(logLock) {
        if (logs.isEmpty()) emptyList()
        else logs.takeLast(limit)
    }
}

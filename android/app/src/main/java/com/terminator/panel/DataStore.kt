package com.terminator.panel

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class DiagLogEntry(
    val ts: String,
    val level: String,
    val source: String,
    val message: String
)

class StorageCorruptException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

class DataStore(context: Context) {
    companion object {
        private const val KEY_ALIAS = "terminator_panel_vault_aes_v1"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val ENVELOPE_PREFIX = "enc:ks1:"
        private const val GCM_TAG_BITS = 128
    }

    val dataDir: File = File(context.filesDir, "data").apply { mkdirs() }
    val sshDir: File = File(context.filesDir, ".ssh").apply { mkdirs() }

    private val passwordsFile = File(dataDir, "passwords.json")
    private val serversFile = File(dataDir, "servers.json")
    private val settingsFile = File(dataDir, "settings.json")
    private val knownHostsFile = File(dataDir, "known_hosts.json")
    private val fileLock = Any()

    private val logs = ArrayList<DiagLogEntry>(80)
    private val logLock = Any()

    init {
        ensureFiles()
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
        kg.init(spec)
        return kg.generateKey()
    }

    fun isEncrypted(value: String?): Boolean = value != null && value.startsWith(ENVELOPE_PREFIX)

    fun encryptSecret(plaintext: String?, aad: String = ""): String {
        if (plaintext.isNullOrEmpty()) return ""
        if (isEncrypted(plaintext)) return plaintext
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        if (aad.isNotEmpty()) {
            cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        }
        val iv = cipher.iv
        val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val ivB64 = Base64.encodeToString(iv, Base64.NO_WRAP)
        val ctB64 = Base64.encodeToString(ct, Base64.NO_WRAP)
        return "$ENVELOPE_PREFIX$ivB64:$ctB64"
    }

    fun decryptSecret(value: String?, aad: String = ""): String {
        if (value.isNullOrEmpty()) return ""
        if (!isEncrypted(value)) return value
        val rest = value.removePrefix(ENVELOPE_PREFIX)
        val parts = rest.split(":")
        if (parts.size != 2) throw IllegalStateException("Некорректный формат зашифрованной записи")
        val iv = Base64.decode(parts[0], Base64.NO_WRAP)
        val ct = Base64.decode(parts[1], Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
        if (aad.isNotEmpty()) {
            cipher.updateAAD(aad.toByteArray(Charsets.UTF_8))
        }
        return String(cipher.doFinal(ct), Charsets.UTF_8)
    }

    private fun backupFileOf(target: File): File = File(target.parentFile, "${target.name}.bak")

    private fun isValidJson(raw: String, expectArray: Boolean): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return false
        return try {
            if (expectArray) JSONArray(trimmed) else JSONObject(trimmed)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun writeSynced(file: File, bytes: ByteArray) {
        FileOutputStream(file).use { fos ->
            fos.write(bytes)
            fos.flush()
            fos.fd.sync()
        }
    }

    private fun writeFileAtomic(target: File, content: String, expectArray: Boolean, updateBackup: Boolean = true) {
        target.parentFile?.mkdirs()
        if (updateBackup && target.exists()) {
            try {
                val prev = target.readText(Charsets.UTF_8)
                if (isValidJson(prev, expectArray)) {
                    val bak = backupFileOf(target)
                    val bakTmp = File(target.parentFile, "${bak.name}.tmp-${UUID.randomUUID()}")
                    writeSynced(bakTmp, prev.toByteArray(Charsets.UTF_8))
                    if (!bakTmp.renameTo(bak)) {
                        bak.writeBytes(prev.toByteArray(Charsets.UTF_8))
                        bakTmp.delete()
                    }
                }
            } catch (e: Exception) {
                recordLog("warn", "storage", "Backup failed for ${target.name}: ${e.message}")
            }
        }
        val tmp = File(target.parentFile, "${target.name}.tmp-${UUID.randomUUID()}")
        try {
            writeSynced(tmp, content.toByteArray(Charsets.UTF_8))
            if (!tmp.renameTo(target)) {
                val backupBytes = if (target.exists()) target.readBytes() else null
                try {
                    writeSynced(target, content.toByteArray(Charsets.UTF_8))
                } catch (e: Exception) {
                    if (backupBytes != null) {
                        try { writeSynced(target, backupBytes) } catch (_: Exception) {}
                    }
                    throw e
                } finally {
                    tmp.delete()
                }
            }
        } catch (e: Exception) {
            if (tmp.exists()) tmp.delete()
            throw e
        }
    }

    private fun preserveCorruptCopy(target: File): File? {
        if (!target.exists()) return null
        return try {
            val fmt = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            val copy = File(target.parentFile, "${target.name}.corrupt.${fmt.format(Date())}-${UUID.randomUUID().toString().take(6)}")
            target.copyTo(copy, overwrite = false)
            copy
        } catch (e: Exception) {
            recordLog("error", "storage", "Failed to save corrupt copy of ${target.name}: ${e.message}")
            null
        }
    }

    private fun <T> readJsonSafe(target: File, expectArray: Boolean, defaultJson: String, parse: (String) -> T): T {
        target.parentFile?.mkdirs()
        val bak = backupFileOf(target)
        if (!target.exists()) {
            if (bak.exists()) {
                return try {
                    val raw = bak.readText(Charsets.UTF_8)
                    val parsed = parse(raw)
                    writeFileAtomic(target, raw, expectArray, updateBackup = false)
                    recordLog("warn", "storage", "${target.name} restored from backup")
                    parsed
                } catch (e: Exception) {
                    throw StorageCorruptException("Файл ${target.name} отсутствует, а резервная копия повреждена", e)
                }
            }
            writeFileAtomic(target, defaultJson, expectArray, updateBackup = false)
            return parse(defaultJson)
        }

        val primaryErr: Exception = try {
            val raw = target.readText(Charsets.UTF_8)
            if (raw.trim().isEmpty()) throw IllegalStateException("Файл пустой")
            return parse(raw)
        } catch (e: Exception) {
            e
        }

        val corruptCopy = preserveCorruptCopy(target)
        recordLog("error", "storage", "Corrupt ${target.name}: ${primaryErr.message}${if (corruptCopy != null) " (saved ${corruptCopy.name})" else ""}")

        if (bak.exists()) {
            return try {
                val raw = bak.readText(Charsets.UTF_8)
                val parsed = parse(raw)
                writeFileAtomic(target, raw, expectArray, updateBackup = false)
                recordLog("warn", "storage", "${target.name} recovered from ${bak.name}")
                parsed
            } catch (bakErr: Exception) {
                throw StorageCorruptException(
                    "Файл ${target.name} и резервная копия повреждены (${primaryErr.message})",
                    bakErr
                )
            }
        }

        throw StorageCorruptException(
            "Файл ${target.name} повреждён (${primaryErr.message}), резервная копия отсутствует",
            primaryErr
        )
    }

    private fun ensureFiles() {
        synchronized(fileLock) {
            if (!dataDir.exists()) dataDir.mkdirs()
            if (!passwordsFile.exists() && !backupFileOf(passwordsFile).exists()) {
                writeFileAtomic(passwordsFile, "[]", expectArray = true, updateBackup = false)
            }
            if (!serversFile.exists() && !backupFileOf(serversFile).exists()) {
                val initObj = JSONObject().apply {
                    put("activeId", JSONObject.NULL)
                    put("items", JSONArray())
                }
                writeFileAtomic(serversFile, initObj.toString(2), expectArray = false, updateBackup = false)
            }
            if (!settingsFile.exists() && !backupFileOf(settingsFile).exists()) {
                writeFileAtomic(settingsFile, "{}", expectArray = false, updateBackup = false)
            }
            if (!knownHostsFile.exists() && !backupFileOf(knownHostsFile).exists()) {
                writeFileAtomic(knownHostsFile, "{}", expectArray = false, updateBackup = false)
            }
        }
    }

    fun readPasswords(): JSONArray = synchronized(fileLock) {
        ensureFiles()
        val arr = readJsonSafe(passwordsFile, expectArray = true, defaultJson = "[]") { raw -> JSONArray(raw) }
        var migrated = false
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val pw = o.optString("password", "")
            val id = o.optString("id", "")
            if (pw.isNotEmpty() && !isEncrypted(pw)) {
                o.put("password", encryptSecret(pw, "password:$id"))
                migrated = true
            }
        }
        if (migrated) {
            writeFileAtomic(passwordsFile, arr.toString(2), expectArray = true)
            recordLog("info", "vault", "Migrated plaintext passwords to Android Keystore")
        }
        arr
    }

    fun writePasswords(items: JSONArray) = synchronized(fileLock) {
        ensureFiles()
        writeFileAtomic(passwordsFile, items.toString(2), expectArray = true)
    }

    fun readServers(): JSONObject = synchronized(fileLock) {
        ensureFiles()
        val defaultJson = JSONObject().apply {
            put("activeId", JSONObject.NULL)
            put("items", JSONArray())
        }.toString(2)
        val obj = readJsonSafe(serversFile, expectArray = false, defaultJson = defaultJson) { raw ->
            val parsed = JSONObject(raw)
            if (!parsed.has("items") || parsed.optJSONArray("items") == null) {
                parsed.put("items", JSONArray())
            }
            parsed
        }
        val items = obj.optJSONArray("items") ?: JSONArray()
        var migrated = false
        for (i in 0 until items.length()) {
            val s = items.optJSONObject(i) ?: continue
            val pw = s.optString("password", "")
            val id = s.optString("id", "")
            if (pw.isNotEmpty() && !isEncrypted(pw)) {
                s.put("password", encryptSecret(pw, "server:$id"))
                migrated = true
            }
        }
        if (migrated) {
            writeFileAtomic(serversFile, obj.toString(2), expectArray = false)
            recordLog("info", "vault", "Migrated plaintext SSH passwords to Android Keystore")
        }
        obj
    }

    fun writeServers(data: JSONObject) = synchronized(fileLock) {
        ensureFiles()
        writeFileAtomic(serversFile, data.toString(2), expectArray = false)
    }

    fun readKnownHosts(): JSONObject = synchronized(fileLock) {
        ensureFiles()
        readJsonSafe(knownHostsFile, expectArray = false, defaultJson = "{}") { raw -> JSONObject(raw) }
    }

    fun writeKnownHosts(data: JSONObject) = synchronized(fileLock) {
        ensureFiles()
        writeFileAtomic(knownHostsFile, data.toString(2), expectArray = false)
    }

    fun readSettings(): JSONObject = synchronized(fileLock) {
        ensureFiles()
        readJsonSafe(settingsFile, expectArray = false, defaultJson = "{}") { raw -> JSONObject(raw) }
    }

    fun writeSettings(settings: JSONObject) = synchronized(fileLock) {
        ensureFiles()
        writeFileAtomic(settingsFile, settings.toString(2), expectArray = false)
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

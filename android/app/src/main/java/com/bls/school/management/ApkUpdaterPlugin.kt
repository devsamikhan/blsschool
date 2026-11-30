package com.bls.school.management

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

@CapacitorPlugin(name = "ApkUpdater")
class ApkUpdaterPlugin : Plugin() {

    private val downloadExecutor = Executors.newSingleThreadExecutor()

    @PluginMethod
    fun getInstalledAppInfo(call: PluginCall) {
        try {
            val pm = context.packageManager
            val pkgName = context.packageName
            val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(pkgName, 0)
            }

            val versionCode: Long = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pkgInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                pkgInfo.versionCode.toLong()
            }

            val result = JSObject().apply {
                put("versionName", pkgInfo.versionName ?: "2.1.0")
                put("versionCode", versionCode)
                put("packageName", pkgName)
            }
            call.resolve(result)
        } catch (e: Exception) {
            call.reject("Failed to read installed app info: ${e.message}", e)
        }
    }

    @PluginMethod
    fun downloadAndInstallApk(call: PluginCall) {
        val rawUrl = call.getString("url")?.trim().orEmpty()
        if (!rawUrl.startsWith("https://") && !rawUrl.startsWith("http://")) {
            call.reject("Invalid APK URL: must begin with http:// or https://")
            return
        }

        val expectedSha256 = call.getString("expectedSha256")?.trim()?.lowercase().orEmpty()
        val rawVersion = call.getString("version")?.trim().orEmpty()
        val safeVersion = rawVersion.replace(Regex("[^a-zA-Z0-9._-]"), "").ifEmpty { "latest" }

        downloadExecutor.execute {
            var connection: HttpURLConnection? = null
            try {
                emitProgress(0L, 0L, 2, "connecting")

                val updatesDir = File(context.externalCacheDir ?: context.cacheDir, "updates").apply {
                    if (!exists()) mkdirs()
                }
                val apkFile = File(updatesDir, "bls-school-$safeVersion.apk")
                if (apkFile.exists()) {
                    apkFile.delete()
                }

                connection = openConnectionFollowingRedirects(rawUrl)
                val statusCode = connection.responseCode
                if (statusCode !in 200..299) {
                    call.reject("APK download failed with HTTP $statusCode")
                    return@execute
                }

                val totalBytes = connection.contentLengthLong.coerceAtLeast(0L)
                val digest = MessageDigest.getInstance("SHA-256")
                var downloadedBytes = 0L
                var lastPercent = -1

                BufferedInputStream(connection.inputStream, 16 * 1024).use { input ->
                    FileOutputStream(apkFile).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            downloadedBytes += read

                            val percent = if (totalBytes > 0L) {
                                ((downloadedBytes * 100L) / totalBytes).toInt().coerceIn(0, 99)
                            } else {
                                0
                            }
                            if (percent != lastPercent) {
                                lastPercent = percent
                                emitProgress(downloadedBytes, totalBytes, percent, "downloading")
                            }
                        }
                        output.flush()
                    }
                }

                emitProgress(downloadedBytes, totalBytes.coerceAtLeast(downloadedBytes), 99, "verifying")
                val actualSha256 = digest.digest().joinToString("") { "%02x".format(it) }
                var verified = false

                if (expectedSha256.isNotEmpty()) {
                    if (actualSha256 != expectedSha256) {
                        apkFile.delete()
                        call.reject("APK SHA-256 verification failed. Expected $expectedSha256, got $actualSha256")
                        return@execute
                    }
                    verified = true
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
                    val settingsIntent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${context.packageName}")
                    ).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(settingsIntent)

                    val permissionRes = JSObject().apply {
                        put("status", "permission_required")
                        put("filePath", apkFile.absolutePath)
                        put("sha256", actualSha256)
                        put("verified", verified)
                        put("message", "Enable 'Allow from this source' in Android Settings, then tap Install Update again.")
                    }
                    call.resolve(permissionRes)
                    return@execute
                }

                emitProgress(downloadedBytes, totalBytes.coerceAtLeast(downloadedBytes), 100, "installing")

                val apkUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    apkFile
                )
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(apkUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                context.startActivity(installIntent)

                val result = JSObject().apply {
                    put("status", "installing")
                    put("filePath", apkFile.absolutePath)
                    put("sha256", actualSha256)
                    put("verified", verified)
                }
                call.resolve(result)
            } catch (e: Exception) {
                call.reject("APK update failed: ${e.message}", e)
            } finally {
                connection?.disconnect()
            }
        }
    }

    private fun openConnectionFollowingRedirects(startUrl: String, maxRedirects: Int = 5): HttpURLConnection {
        var currentUrl = startUrl
        var redirects = 0
        while (redirects <= maxRedirects) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20000
                readTimeout = 30000
                requestMethod = "GET"
                setRequestProperty("User-Agent", "BLS-School-Android-Updater/2.1.0")
            }
            val code = conn.responseCode
            if (code == HttpURLConnection.HTTP_MOVED_PERM ||
                code == HttpURLConnection.HTTP_MOVED_TEMP ||
                code == HttpURLConnection.HTTP_SEE_OTHER ||
                code == 307 ||
                code == 308
            ) {
                val nextLocation = conn.getHeaderField("Location")
                conn.disconnect()
                if (nextLocation.isNullOrBlank()) {
                    throw IllegalStateException("Redirect response missing Location header")
                }
                currentUrl = URL(URL(currentUrl), nextLocation).toString()
                redirects += 1
                continue
            }
            return conn
        }
        throw IllegalStateException("Too many HTTP redirects while downloading APK")
    }

    private fun emitProgress(downloadedBytes: Long, totalBytes: Long, percent: Int, stage: String) {
        val data = JSObject().apply {
            put("downloadedBytes", downloadedBytes)
            put("totalBytes", totalBytes)
            put("percent", percent)
            put("stage", stage)
        }
        notifyListeners("downloadProgress", data)
    }
}

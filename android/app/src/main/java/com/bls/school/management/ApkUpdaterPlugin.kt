package com.bls.school.management

import android.content.Intent
import android.content.pm.PackageInfo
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
import java.net.InetAddress
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.jar.JarFile
import javax.net.ssl.HttpsURLConnection

@CapacitorPlugin(name = "ApkUpdater")
class ApkUpdaterPlugin : Plugin() {

    private val downloadExecutor = Executors.newSingleThreadExecutor()

    companion object {
        private val SHA256_HEX_REGEX = Regex("^[0-9a-f]{64}$")
        private const val MAX_APK_BYTES = 150L * 1024L * 1024L // 150 MB
    }

    private fun resolveAppVersionName(): String {
        return try {
            getInstalledPackageInfo(context.packageManager, context.packageName, 0).versionName
                ?.takeIf { it.isNotBlank() }
                ?: "unknown"
        } catch (_: Exception) {
            "unknown"
        }
    }

    @PluginMethod
    fun getInstalledAppInfo(call: PluginCall) {
        try {
            val pm = context.packageManager
            val pkgName = context.packageName
            val pkgInfo = getInstalledPackageInfo(pm, pkgName, 0)
            val versionCode = extractVersionCode(pkgInfo)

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
        if (!rawUrl.startsWith("https://", ignoreCase = true)) {
            call.reject("Invalid APK URL: https:// is required")
            return
        }

        val expectedSha256 = call.getString("expectedSha256")?.trim()?.lowercase().orEmpty()
        if (!SHA256_HEX_REGEX.matches(expectedSha256)) {
            call.reject("Invalid or missing expectedSha256: 64-character hex SHA-256 checksum is required")
            return
        }

        val rawVersion = call.getString("version")?.trim().orEmpty()
        val safeVersion = rawVersion.replace(Regex("[^a-zA-Z0-9._-]"), "").ifEmpty { "latest" }

        downloadExecutor.execute {
            var connection: HttpsURLConnection? = null
            var apkFile: File? = null
            try {
                emitProgress(0L, 0L, 2, "connecting")

                // Store APKs exclusively in private internal cacheDir/updates and clean stale APKs
                val updatesDir = File(context.cacheDir, "updates").apply {
                    if (!exists()) mkdirs()
                }
                updatesDir.listFiles()?.forEach { existing ->
                    if (existing.isFile && existing.name.endsWith(".apk", ignoreCase = true)) {
                        existing.delete()
                    }
                }

                val targetApk = File(updatesDir, "bls-school-$safeVersion.apk")
                apkFile = targetApk

                connection = openConnectionFollowingRedirects(rawUrl)
                val statusCode = connection.responseCode
                if (statusCode !in 200..299) {
                    targetApk.delete()
                    call.reject("APK download failed with HTTP $statusCode")
                    return@execute
                }

                val totalBytes = connection.contentLengthLong.coerceAtLeast(0L)
                if (totalBytes > MAX_APK_BYTES) {
                    targetApk.delete()
                    call.reject("APK exceeds maximum allowed size (${MAX_APK_BYTES / (1024L * 1024L)} MB)")
                    return@execute
                }
                val digest = MessageDigest.getInstance("SHA-256")
                var downloadedBytes = 0L
                var lastPercent = -1

                BufferedInputStream(connection.inputStream, 16 * 1024).use { input ->
                    FileOutputStream(targetApk).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            downloadedBytes += read
                            if (downloadedBytes > MAX_APK_BYTES) {
                                throw SecurityException("APK download exceeded maximum allowed size (${MAX_APK_BYTES / (1024L * 1024L)} MB)")
                            }
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)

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
                if (actualSha256 != expectedSha256) {
                    targetApk.delete()
                    call.reject("APK SHA-256 verification failed. Expected $expectedSha256, got $actualSha256")
                    return@execute
                }

                val archiveError = verifyApkArchive(targetApk)
                if (archiveError != null) {
                    targetApk.delete()
                    call.reject(archiveError)
                    return@execute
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
                        put("filePath", targetApk.absolutePath)
                        put("sha256", actualSha256)
                        put("verified", true)
                        put("message", "Enable 'Allow from this source' in Android Settings, then tap Install Update again.")
                    }
                    call.resolve(permissionRes)
                    return@execute
                }

                emitProgress(downloadedBytes, totalBytes.coerceAtLeast(downloadedBytes), 100, "installing")

                val apkUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    targetApk
                )
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(apkUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                context.startActivity(installIntent)

                val result = JSObject().apply {
                    put("status", "installing")
                    put("filePath", targetApk.absolutePath)
                    put("sha256", actualSha256)
                    put("verified", true)
                }
                call.resolve(result)
            } catch (e: Exception) {
                apkFile?.delete()
                call.reject("APK update failed: ${e.message}", e)
            } finally {
                connection?.disconnect()
            }
        }
    }

    private fun openConnectionFollowingRedirects(startUrl: String, maxRedirects: Int = 5): HttpsURLConnection {
        var currentUrl = startUrl
        var redirects = 0
        while (redirects <= maxRedirects) {
            val validatedUrl = validateHttpsUrlAndHost(currentUrl)
            val conn = (validatedUrl.openConnection() as? HttpsURLConnection
                ?: throw SecurityException("Only HTTPS connections are permitted")).apply {
                instanceFollowRedirects = false
                connectTimeout = 20000
                readTimeout = 30000
                requestMethod = "GET"
                setRequestProperty("User-Agent", "BLS-School-Android-Updater/${resolveAppVersionName()}")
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
                currentUrl = URL(validatedUrl, nextLocation).toString()
                redirects += 1
                continue
            }
            return conn
        }
        throw IllegalStateException("Too many HTTP redirects while downloading APK")
    }

    private fun validateHttpsUrlAndHost(rawUrl: String): URL {
        val url = URL(rawUrl)
        if (!url.protocol.equals("https", ignoreCase = true)) {
            throw SecurityException("Insecure URL scheme rejected (https required): ${url.protocol}")
        }
        val host = url.host
        if (host.isNullOrBlank()) {
            throw SecurityException("APK URL is missing a valid host")
        }
        val addresses = InetAddress.getAllByName(host)
        if (addresses.isEmpty()) {
            throw SecurityException("Unable to resolve host: $host")
        }
        for (addr in addresses) {
            if (isBlockedAddress(addr)) {
                throw SecurityException("Blocked SSRF target address for host $host: ${addr.hostAddress}")
            }
        }
        return url
    }

    private fun isBlockedAddress(addr: InetAddress): Boolean {
        if (addr.isAnyLocalAddress ||
            addr.isLoopbackAddress ||
            addr.isLinkLocalAddress ||
            addr.isSiteLocalAddress ||
            addr.isMulticastAddress
        ) {
            return true
        }
        val bytes = addr.address
        if (bytes.size == 4) {
            val b0 = bytes[0].toInt() and 0xFF
            val b1 = bytes[1].toInt() and 0xFF
            if (b0 == 0) return true // 0.0.0.0/8
            if (b0 == 100 && b1 in 64..127) return true // 100.64.0.0/10 CGNAT
            if (b0 >= 240) return true // 240.0.0.0/4 reserved
        } else if (bytes.size == 16) {
            val b0 = bytes[0].toInt() and 0xFF
            if ((b0 and 0xFE) == 0xFC) return true // fc00::/7 IPv6 ULA
        }
        return false
    }

    private fun verifyApkArchive(apkFile: File): String? {
        val pm = context.packageManager
        val pkgName = context.packageName
        val signingFlag = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            @Suppress("DEPRECATION")
            PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
        } else {
            @Suppress("DEPRECATION")
            PackageManager.GET_SIGNATURES
        }

        val installedInfo = getInstalledPackageInfo(pm, pkgName, signingFlag)
        val archiveInfo = getArchivePackageInfo(pm, apkFile.absolutePath, signingFlag)
            ?: return "Downloaded file is not a valid Android APK package."

        if (archiveInfo.packageName != pkgName) {
            return "APK package name mismatch: expected $pkgName, got ${archiveInfo.packageName}"
        }

        val installedVersionCode = extractVersionCode(installedInfo)
        val archiveVersionCode = extractVersionCode(archiveInfo)
        if (archiveVersionCode < installedVersionCode) {
            return "APK version downgrade blocked: archive versionCode $archiveVersionCode < installed $installedVersionCode"
        }

        val installedCertDigests = extractSignerDigests(installedInfo)
        var archiveCertDigests = extractSignerDigests(archiveInfo)
        if (archiveCertDigests.isEmpty()) {
            archiveCertDigests = readJarSignerDigests(apkFile)
        }
        if (installedCertDigests.isEmpty() || archiveCertDigests.isEmpty() || installedCertDigests.intersect(archiveCertDigests).isEmpty()) {
            val instShort = installedCertDigests.firstOrNull()?.take(8) ?: "none"
            val archShort = archiveCertDigests.firstOrNull()?.take(8) ?: "none"
            return "APK signing certificate mismatch (installed=$instShort, downloaded=$archShort): please use Direct Download to install."
        }

        return null
    }

    private fun getInstalledPackageInfo(pm: PackageManager, pkgName: String, flags: Int): PackageInfo {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(flags.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageInfo(pkgName, flags)
        }
    }

    private fun getArchivePackageInfo(pm: PackageManager, archivePath: String, flags: Int): PackageInfo? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(archivePath, PackageManager.PackageInfoFlags.of(flags.toLong()))
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(archivePath, flags)
        }
    }

    private fun extractVersionCode(pkgInfo: PackageInfo): Long {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkgInfo.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            pkgInfo.versionCode.toLong()
        }
    }

    private fun extractSignerDigests(pkgInfo: PackageInfo): Set<String> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val info = pkgInfo.signingInfo
            val modern = info?.apkContentsSigners?.takeIf { it.isNotEmpty() }
                ?: info?.signingCertificateHistory?.takeIf { it.isNotEmpty() }
            @Suppress("DEPRECATION")
            modern ?: pkgInfo.signatures
        } else {
            @Suppress("DEPRECATION")
            pkgInfo.signatures
        } ?: return emptySet()

        val md = MessageDigest.getInstance("SHA-256")
        return signatures.map { sig ->
            md.reset()
            md.digest(sig.toByteArray()).joinToString("") { "%02x".format(it) }
        }.toSet()
    }

    private fun readJarSignerDigests(apkFile: File): Set<String> {
        return try {
            val md = MessageDigest.getInstance("SHA-256")
            val digests = mutableSetOf<String>()
            JarFile(apkFile, true).use { jar ->
                val manifestEntry = jar.getJarEntry("AndroidManifest.xml") ?: return@use
                jar.getInputStream(manifestEntry).use { stream ->
                    val buf = ByteArray(8192)
                    while (stream.read(buf) != -1) {
                        // Drain stream so JarVerifier populates entry certificates
                    }
                }
                manifestEntry.certificates?.forEach { cert ->
                    md.reset()
                    digests.add(md.digest(cert.encoded).joinToString("") { "%02x".format(it) })
                }
            }
            digests
        } catch (_: Exception) {
            emptySet()
        }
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

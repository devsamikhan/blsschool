package com.bls.school.management

import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.util.Base64
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors

@CapacitorPlugin(name = "PdfShare")
class PdfSharePlugin : Plugin() {

    private val ioExecutor = Executors.newSingleThreadExecutor()

    companion object {
        private const val MAX_PDF_BYTES = 32 * 1024 * 1024 // 32 MB
        private const val CLEANUP_MAX_AGE_MS = 24 * 60 * 60 * 1000L
    }

    private fun sanitizePdfFilename(raw: String?): String {
        val cleaned = (raw ?: "bls_document.pdf")
            .trim()
            .replace(Regex("[^a-zA-Z0-9._-]"), "_")
            .trim('_', '.')
        val base = if (cleaned.isEmpty()) "bls_document" else cleaned
        return if (base.endsWith(".pdf", ignoreCase = true)) base else "$base.pdf"
    }

    private fun cleanupStaleCachedPdfs(dir: File) {
        val cutoff = System.currentTimeMillis() - CLEANUP_MAX_AGE_MS
        dir.listFiles()?.forEach { f ->
            if (f.isFile && f.lastModified() < cutoff) {
                f.delete()
            }
        }
    }

    private fun writePdfToDownloads(bytes: ByteArray, safeName: String): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                put(MediaStore.Downloads.MIME_TYPE, "application/pdf")
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/BLS-School")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            val uri = resolver.insert(collection, values)
                ?: throw IllegalStateException("Failed to create MediaStore download entry")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    out.write(bytes)
                    out.flush()
                } ?: throw IllegalStateException("Failed to open MediaStore output stream")

                val doneValues = ContentValues().apply {
                    put(MediaStore.Downloads.IS_PENDING, 0)
                }
                resolver.update(uri, doneValues, null, null)
                return uri.toString()
            } catch (err: Exception) {
                resolver.delete(uri, null, null)
                throw err
            }
        } else {
            val appDownloads = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                ?: context.filesDir
            val destDir = File(appDownloads, "BLS-School").apply { if (!exists()) mkdirs() }
            val destFile = File(destDir, safeName)
            FileOutputStream(destFile).use { out ->
                out.write(bytes)
                out.flush()
            }
            return destFile.absolutePath
        }
    }

    private fun findInstalledWhatsAppPackage(pm: PackageManager): String? {
        for (pkg in listOf("com.whatsapp", "com.whatsapp.w4b")) {
            try {
                pm.getPackageInfo(pkg, 0)
                return pkg
            } catch (_: Exception) {
                // Not installed, try next
            }
        }
        return null
    }

    @PluginMethod
    fun saveAndSharePdf(call: PluginCall) {
        val rawBase64 = call.getString("base64Data")?.trim().orEmpty()
        if (rawBase64.isEmpty()) {
            call.reject("Missing base64Data for PDF")
            return
        }

        val safeName = sanitizePdfFilename(call.getString("filename"))
        val title = call.getString("title")?.trim().takeUnless { it.isNullOrEmpty() } ?: safeName
        val shareText = call.getString("text")?.trim().takeUnless { it.isNullOrEmpty() } ?: title
        val shareToWhatsApp = call.getBoolean("shareToWhatsApp", false) ?: false
        val action = (call.getString("action") ?: "save").trim().lowercase()

        ioExecutor.execute {
            try {
                val pureB64 = rawBase64.substringAfter("base64,", rawBase64)
                val pdfBytes = Base64.decode(pureB64, Base64.DEFAULT)
                if (pdfBytes.isEmpty()) {
                    call.reject("Decoded PDF payload is empty")
                    return@execute
                }
                if (pdfBytes.size > MAX_PDF_BYTES) {
                    call.reject("PDF exceeds maximum allowed size (${MAX_PDF_BYTES / (1024 * 1024)} MB)")
                    return@execute
                }

                // Cache inside FileProvider-exposed directory for URI sharing/viewing
                val cacheDir = File(context.cacheDir, "shared_pdfs").apply {
                    if (!exists()) mkdirs()
                }
                cleanupStaleCachedPdfs(cacheDir)
                val cachedFile = File(cacheDir, safeName)
                FileOutputStream(cachedFile).use { out ->
                    out.write(pdfBytes)
                    out.flush()
                }

                val authority = "${context.packageName}.fileprovider"
                val contentUri: Uri = FileProvider.getUriForFile(context, authority, cachedFile)

                // Always persist a copy in Downloads/BLS-School on save/open
                var downloadsRef: String? = null
                if (action == "save" || action == "open") {
                    downloadsRef = runCatching { writePdfToDownloads(pdfBytes, safeName) }.getOrNull()
                }

                Handler(Looper.getMainLooper()).post {
                    try {
                        val currentActivity = activity ?: run {
                            val res = JSObject().apply {
                                put("ok", true)
                                put("filename", safeName)
                                put("method", "saved")
                                put("filePath", downloadsRef ?: cachedFile.absolutePath)
                            }
                            call.resolve(res)
                            return@post
                        }

                        if (action == "save" && !shareToWhatsApp) {
                            // Try opening chooser or return saved path cleanly; when user taps PDF button on Android,
                            // opening viewer gives immediate visual preview + system Share/Download options.
                            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                                setDataAndType(contentUri, "application/pdf")
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            val chooser = Intent.createChooser(viewIntent, title)
                            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            val resInfoList = context.packageManager.queryIntentActivities(viewIntent, PackageManager.MATCH_DEFAULT_ONLY)
                            if (resInfoList.isNotEmpty()) {
                                for (resolveInfo in resInfoList) {
                                    context.grantUriPermission(
                                        resolveInfo.activityInfo.packageName,
                                        contentUri,
                                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                                    )
                                }
                                currentActivity.startActivity(chooser)
                                call.resolve(JSObject().apply {
                                    put("ok", true)
                                    put("filename", safeName)
                                    put("method", "saved_and_opened")
                                    put("filePath", downloadsRef ?: cachedFile.absolutePath)
                                })
                                return@post
                            }
                        }

                        if (action == "open") {
                            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                                setDataAndType(contentUri, "application/pdf")
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            if (viewIntent.resolveActivity(context.packageManager) != null) {
                                currentActivity.startActivity(Intent.createChooser(viewIntent, title))
                                call.resolve(JSObject().apply {
                                    put("ok", true)
                                    put("filename", safeName)
                                    put("method", "opened")
                                    put("filePath", downloadsRef ?: cachedFile.absolutePath)
                                })
                                return@post
                            }
                        }

                        // Share Intent (WhatsApp targeted if requested & installed, else Android Share Sheet)
                        val sendIntent = Intent(Intent.ACTION_SEND).apply {
                            type = "application/pdf"
                            putExtra(Intent.EXTRA_STREAM, contentUri)
                            putExtra(Intent.EXTRA_SUBJECT, title)
                            putExtra(Intent.EXTRA_TEXT, shareText)
                            clipData = ClipData.newUri(context.contentResolver, title, contentUri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }

                        val waPkg = if (shareToWhatsApp) findInstalledWhatsAppPackage(context.packageManager) else null
                        if (waPkg != null) {
                            sendIntent.setPackage(waPkg)
                            context.grantUriPermission(waPkg, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            try {
                                currentActivity.startActivity(sendIntent)
                                call.resolve(JSObject().apply {
                                    put("ok", true)
                                    put("filename", safeName)
                                    put("method", "whatsapp")
                                    put("filePath", cachedFile.absolutePath)
                                })
                                return@post
                            } catch (_: Exception) {
                                sendIntent.setPackage(null)
                            }
                        }

                        val resInfoList = context.packageManager.queryIntentActivities(sendIntent, PackageManager.MATCH_DEFAULT_ONLY)
                        for (resolveInfo in resInfoList) {
                            context.grantUriPermission(
                                resolveInfo.activityInfo.packageName,
                                contentUri,
                                Intent.FLAG_GRANT_READ_URI_PERMISSION
                            )
                        }
                        val chooser = Intent.createChooser(sendIntent, "Share $title")
                        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        currentActivity.startActivity(chooser)

                        call.resolve(JSObject().apply {
                            put("ok", true)
                            put("filename", safeName)
                            put("method", if (shareToWhatsApp) "share_sheet" else "saved_and_shared")
                            put("filePath", downloadsRef ?: cachedFile.absolutePath)
                        })
                    } catch (e: Exception) {
                        call.reject("Failed to open Android PDF share/viewer: ${e.message}", e)
                    }
                }
            } catch (e: Exception) {
                call.reject("Failed to process PDF on Android: ${e.message}", e)
            }
        }
    }

    @PluginMethod
    fun printHtml(call: PluginCall) {
        val html = call.getString("html").orEmpty()
        if (html.isBlank()) {
            call.reject("HTML content is empty")
            return
        }
        val jobName = (call.getString("jobName") ?: "BLS School Document").trim().ifEmpty { "BLS School Document" }

        Handler(Looper.getMainLooper()).post {
            try {
                val currentActivity = activity ?: run {
                    call.reject("Activity unavailable for printing")
                    return@post
                }
                val webView = WebView(currentActivity)
                webView.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        try {
                            val printManager = currentActivity.getSystemService(Context.PRINT_SERVICE) as? PrintManager
                            if (printManager == null) {
                                call.reject("Android PrintManager unavailable")
                                return
                            }
                            val adapter = view.createPrintDocumentAdapter(jobName)
                            printManager.print(jobName, adapter, PrintAttributes.Builder().build())
                            call.resolve(JSObject().apply {
                                put("ok", true)
                                put("method", "android_print_manager")
                            })
                        } catch (e: Exception) {
                            call.reject("Android Print Spooler failed: ${e.message}", e)
                        }
                    }
                }
                webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
            } catch (e: Exception) {
                call.reject("Unable to initialize Android print adapter: ${e.message}", e)
            }
        }
    }
}

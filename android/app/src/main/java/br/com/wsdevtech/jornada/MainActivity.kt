package br.com.wsdevtech.jornada

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import androidx.webkit.WebViewAssetLoader

class MainActivity : Activity() {
    private lateinit var web: WebView
    private var startAfterPermission = false
    private var activityPermissionRequested = false
    private var pendingReport: ByteArray? = null
    private val reportRequest = 702
    private val maxReportBytes = 8 * 1024 * 1024

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.setGeolocationEnabled(true)
        web.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: android.webkit.GeolocationPermissions.Callback?) {
                callback?.invoke(origin, hasLocationPermission(), false)
            }
        }
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView?, request: android.webkit.WebResourceRequest?) =
                request?.url?.let(loader::shouldInterceptRequest)
        }
        web.addJavascriptInterface(NativeBridge(), "AndroidJornadaNative")
        setContentView(web)
        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
    }

    private fun hasLocationPermission() =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun hasNotificationPermission() = Build.VERSION.SDK_INT < 33 ||
        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun hasActivityPermission() = Build.VERSION.SDK_INT < 29 ||
        checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED

    private fun requestTrackingPermissions() {
        startAfterPermission = true
        activityPermissionRequested = true
        val permissions = mutableListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= 29) permissions += Manifest.permission.ACTIVITY_RECOGNITION
        if (Build.VERSION.SDK_INT >= 33) permissions += Manifest.permission.POST_NOTIFICATIONS
        requestPermissions(permissions.distinct().toTypedArray(), 701)
    }

    private fun launchService() {
        val intent = Intent(this, TrackingService::class.java).setAction(TrackingService.ACTION_START)
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent) else startService(intent)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != 701) return
        if (startAfterPermission && hasLocationPermission() && hasNotificationPermission()) launchService()
        else web.post { web.evaluateJavascript("window.__nativePermissionDenied?.()", null) }
        startAfterPermission = false
    }

    private fun reportResult(message: String) {
        if (::web.isInitialized) web.post {
            web.evaluateJavascript("window.__reportExportResult?.(" + JSONObject.quote(message) + ")", null)
        }
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != reportRequest) return
        val bytes = pendingReport
        pendingReport = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) {
            reportResult("Salvamento cancelado.")
            return
        }
        if (bytes == null) {
            reportResult("O relatório não está mais disponível. Gere novamente.")
            return
        }
        Thread {
            try {
                val output = contentResolver.openOutputStream(uri, "w") ?: throw IllegalStateException("No output stream")
                output.use { it.write(bytes) }
                reportResult("PDF salvo com sucesso.")
            } catch (_: Exception) {
                reportResult("Não foi possível salvar o PDF. Tente novamente.")
            }
        }.start()
    }

    private inner class NativeBridge {
        @JavascriptInterface fun saveReportPdf(filename: String, encoded: String) {
            // Accept only the locally packaged page, a bounded PDF, and a fixed filename pattern.
            if (!Regex("^Jornada-espelho-[0-9]{4}-[0-9]{2}(-[0-9]{2})?\\.pdf$").matches(filename) ||
                encoded.length > (maxReportBytes + 2) / 3 * 4) {
                reportResult("Arquivo inválido ou muito grande. Exporte por dia.")
                return
            }
            val bytes = try { Base64.decode(encoded, Base64.DEFAULT) } catch (_: IllegalArgumentException) { null }
            if (bytes == null || bytes.size < 8 || bytes.size > maxReportBytes ||
                String(bytes.copyOfRange(0, 5), Charsets.US_ASCII) != "%PDF-") {
                reportResult("Arquivo PDF inválido.")
                return
            }
            runOnUiThread {
                if (web.url != "https://appassets.androidplatform.net/assets/www/index.html") {
                    reportResult("Exportação disponível apenas no aplicativo.")
                    return@runOnUiThread
                }
                if (pendingReport != null) {
                    reportResult("Já existe um salvamento em andamento.")
                    return@runOnUiThread
                }
                pendingReport = bytes
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/pdf")
                    .putExtra(Intent.EXTRA_TITLE, filename)
                try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(intent, reportRequest)
                } catch (_: Exception) {
                    pendingReport = null
                    reportResult("Não foi possível abrir o seletor de arquivos.")
                }
            }
        }

        @JavascriptInterface fun startTracking(): Boolean {
            runOnUiThread {
                if (hasLocationPermission() && hasNotificationPermission() &&
                    (hasActivityPermission() || activityPermissionRequested)) launchService()
                else requestTrackingPermissions()
            }
            return true
        }

        @JavascriptInterface fun stopTracking() {
            runOnUiThread {
                TrackingService.acknowledgePausePrompt(this@MainActivity)
                stopService(Intent(this@MainActivity, TrackingService::class.java))
            }
        }

        @JavascriptInterface fun acknowledgePausePrompt() {
            runOnUiThread { TrackingService.acknowledgePausePrompt(this@MainActivity) }
        }

        @JavascriptInterface fun activityState(): String =
            getSharedPreferences(ActivityRecognitionReceiver.PREFS, MODE_PRIVATE).run {
                JSONObject()
                    .put("kind", getString(ActivityRecognitionReceiver.KIND, "unknown"))
                    .put("at", getLong(ActivityRecognitionReceiver.AT, 0L))
                    .put("confidence", getInt(ActivityRecognitionReceiver.CONFIDENCE, 0))
                    .toString()
            }

        @JavascriptInterface fun drainFixes(): String =
            synchronized(TrackingService.QUEUE.intern()) {
                getSharedPreferences(TrackingService.PREFS, MODE_PRIVATE).run {
                    val result = getString(TrackingService.QUEUE, "[]") ?: "[]"
                    edit().putString(TrackingService.QUEUE, "[]").apply()
                    result
                }
            }

        @JavascriptInterface fun notificationSettings() {
            runOnUiThread {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
                startActivity(intent)
            }
        }

        @JavascriptInterface fun notifyAlert(text: String) {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
            val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val alert = Notification.Builder(this@MainActivity, TrackingService.ALERT_CHANNEL)
                .setContentTitle("Aviso de direção")
                .setContentText(text)
                .setStyle(Notification.BigTextStyle().bigText(text))
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setCategory(Notification.CATEGORY_ALARM)
                .setAutoCancel(true)
                .build()
            manager.notify(TrackingService.ALERT_NOTIFICATION_ID, alert)
        }
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (::web.isInitialized && web.canGoBack()) web.goBack() else super.onBackPressed()
    }
}



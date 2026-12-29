package br.com.wsdevtech.jornada

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.media.AudioAttributes
import android.net.Uri
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.PowerManager
import android.app.PendingIntent
import android.os.SystemClock
import com.google.android.gms.location.ActivityRecognition
import org.json.JSONArray
import org.json.JSONObject

class TrackingService : Service(), LocationListener {
    companion object {
        const val ACTION_START = "br.com.wsdevtech.jornada.START"
        const val PREFS = "jornada_native_gps"
        const val QUEUE = "fixes"
        private const val CHANNEL = "jornada_tracking"
        const val ALERT_CHANNEL = "jornada_drive_alerts_v2"
        const val ALERT_NOTIFICATION_ID = 702
        private const val PAUSE_PROMPT_NOTIFICATION_ID = 703
        private const val PAUSE_PROMPT_MS = 5 * 60 * 1000L
        private const val NOTIFICATION_ID = 701
        private const val MAX_FIXES = 20000
    }

    private lateinit var locationManager: LocationManager
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastNotificationAt = 0L
    private var activityPendingIntent: PendingIntent? = null
    private var lastLocation: Location? = null
    private var stationarySinceElapsed = 0L
    private var pausePromptShown = false

    override fun onCreate() {
        super.onCreate()
        createChannel()
        startForeground(NOTIFICATION_ID, notification("Aguardando sinal do GPS"))
        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Jornada:GPS").apply {
            setReferenceCounted(false)
            acquire(12 * 60 * 60 * 1000L)
        }
        locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        beginUpdates()
        beginActivityRecognition()
    }

    private fun beginUpdates() {
        val fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fine && !coarse) { stopSelf(); return }
        try {
            val provider = if (fine && locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER))
                LocationManager.GPS_PROVIDER else LocationManager.NETWORK_PROVIDER
            locationManager.requestLocationUpdates(provider, 2000L, 0f, this, android.os.Looper.getMainLooper())
        } catch (_: SecurityException) { stopSelf() }
        catch (_: IllegalArgumentException) { stopSelf() }
    }

    override fun onLocationChanged(location: Location) {
        if (location.accuracy > 100f) return
        updatePausePrompt(location)
        val activity = getSharedPreferences(ActivityRecognitionReceiver.PREFS, MODE_PRIVATE).run {
            JSONObject()
                .put("kind", getString(ActivityRecognitionReceiver.KIND, "unknown"))
                .put("at", getLong(ActivityRecognitionReceiver.AT, 0L))
                .put("confidence", getInt(ActivityRecognitionReceiver.CONFIDENCE, 0))
        }
        val item = JSONObject()
            .put("t", location.time)
            .put("a", location.latitude)
            .put("o", location.longitude)
            .put("c", location.accuracy.toDouble())
            .put("v", if (location.hasSpeed()) location.speed.toDouble() else JSONObject.NULL)
            .put("activity", activity)
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        synchronized(QUEUE.intern()) {
            val queue = try { JSONArray(prefs.getString(QUEUE, "[]")) } catch (_: Exception) { JSONArray() }
            queue.put(item)
            val trimmed = JSONArray()
            for (i in maxOf(0, queue.length() - MAX_FIXES) until queue.length()) trimmed.put(queue.getJSONObject(i))
            prefs.edit().putString(QUEUE, trimmed.toString()).apply()
        }
        if (SystemClock.elapsedRealtime() - lastNotificationAt > 30000) {
            lastNotificationAt = SystemClock.elapsedRealtime()
            val speed = if (location.hasSpeed()) " · ${(location.speed * 3.6).toInt()} km/h" else ""
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager)
                .notify(NOTIFICATION_ID, notification("GPS ativo$speed · jornada sendo registrada"))
        }
    }

    private fun updatePausePrompt(location: Location) {
        if (location.accuracy > 35f) return
        val previous = lastLocation
        val elapsedSeconds = previous?.let {
            (location.elapsedRealtimeNanos - it.elapsedRealtimeNanos).coerceAtLeast(0L) / 1_000_000_000.0
        } ?: 0.0
        val speedMetersPerSecond = if (location.hasSpeed()) location.speed.toDouble() else if (previous != null && elapsedSeconds > 0.0) {
            previous.distanceTo(location).toDouble() / elapsedSeconds
        } else null
        lastLocation = Location(location)
        val nowElapsed = SystemClock.elapsedRealtime()
        when {
            speedMetersPerSecond == null -> return
            speedMetersPerSecond <= 1.0 -> {
                if (stationarySinceElapsed == 0L) stationarySinceElapsed = nowElapsed
                if (!pausePromptShown && nowElapsed - stationarySinceElapsed >= PAUSE_PROMPT_MS) {
                    pausePromptShown = true
                    showPausePrompt()
                }
            }
            speedMetersPerSecond >= 2.5 -> {
                stationarySinceElapsed = 0L
                pausePromptShown = false
                (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).cancel(PAUSE_PROMPT_NOTIFICATION_ID)
            }
        }
    }

    private fun showPausePrompt() {
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
        launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val immutableFlag = if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or immutableFlag
        val openApp = PendingIntent.getActivity(this, PAUSE_PROMPT_NOTIFICATION_ID, launch, flags)
        val notification = Notification.Builder(this, ALERT_CHANNEL)
            .setContentTitle("Parada detectada")
            .setContentText("Você está parado há mais de 5 minutos. Toque para informar se é pausa ou trabalho.")
            .setStyle(Notification.BigTextStyle().bigText("O GPS detectou uma parada contínua de mais de 5 minutos. Abra o Jornada na Estrada para informar se é uma pausa ou uma parada de trabalho."))
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentIntent(openApp)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_REMINDER)
            .build()
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(PAUSE_PROMPT_NOTIFICATION_ID, notification)
    }

    private fun beginActivityRecognition() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
            checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) != PackageManager.PERMISSION_GRANTED) return
        val intent = Intent(this, ActivityRecognitionReceiver::class.java).setAction(ActivityRecognitionReceiver.ACTION)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        val pending = PendingIntent.getBroadcast(this, 702, intent, flags)
        activityPendingIntent = pending
        ActivityRecognition.getClient(this).requestActivityUpdates(5000L, pending)
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(CHANNEL, "Jornada e GPS", NotificationManager.IMPORTANCE_LOW)
            channel.description = "Notificação contínua durante o registro da jornada"
            val alerts = NotificationChannel(ALERT_CHANNEL, "Avisos de direção", NotificationManager.IMPORTANCE_HIGH)
            alerts.description = "Avisos antes e ao atingir 5h30 de direção registrada"
            alerts.setSound(
                Uri.parse("android.resource://" + packageName + "/" + R.raw.jornada_alerta),
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            alerts.enableVibration(true)
            alerts.vibrationPattern = longArrayOf(0, 350, 200, 350)
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).apply {
                createNotificationChannel(channel)
                createNotificationChannel(alerts)
            }
        }
    }

    private fun notification(text: String): Notification {
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        return builder.setContentTitle("Jornada na Estrada")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
    @Deprecated("Deprecated in Android") override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}

    override fun onDestroy() {
        try { locationManager.removeUpdates(this) } catch (_: Exception) { }
        activityPendingIntent?.let { ActivityRecognition.getClient(this).removeActivityUpdates(it) }
        activityPendingIntent = null
        if (wakeLock?.isHeld == true) wakeLock?.release()
        wakeLock = null
        super.onDestroy()
    }
}


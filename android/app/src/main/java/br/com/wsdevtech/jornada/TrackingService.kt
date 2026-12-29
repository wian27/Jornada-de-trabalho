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
        private const val PAUSE_PROMPT_ARMED = "pause_prompt_armed_v1"
        // Both GPS callbacks and the bridge acknowledgment run on the main thread.
        private var activeService: TrackingService? = null

        fun acknowledgePausePrompt(context: Context) {
            activeService?.pausePrompt?.acknowledge(SystemClock.elapsedRealtime())
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putBoolean(PAUSE_PROMPT_ARMED, false).apply()
            (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .cancel(PAUSE_PROMPT_NOTIFICATION_ID)
        }
        private const val NOTIFICATION_ID = 701
        private const val MAX_FIXES = 20000
    }

    private lateinit var locationManager: LocationManager
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastNotificationAt = 0L
    private var activityPendingIntent: PendingIntent? = null
    private var pauseSpeedAnchor: Location? = null
    private lateinit var pausePrompt: PausePromptPolicy

    override fun onCreate() {
        super.onCreate()
        pausePrompt = PausePromptPolicy(getSharedPreferences(PREFS, MODE_PRIVATE)
            .getBoolean(PAUSE_PROMPT_ARMED, false))
        activeService = this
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
        val activity = getSharedPreferences(ActivityRecognitionReceiver.PREFS, MODE_PRIVATE).run {
            JSONObject()
                .put("kind", getString(ActivityRecognitionReceiver.KIND, "unknown"))
                .put("at", getLong(ActivityRecognitionReceiver.AT, 0L))
                .put("confidence", getInt(ActivityRecognitionReceiver.CONFIDENCE, 0))
        }
        updatePausePrompt(location, activity)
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

    private fun updatePausePrompt(location: Location, activity: JSONObject) {
        val elapsed = location.elapsedRealtimeNanos / 1_000_000L
        val age = SystemClock.elapsedRealtime() - elapsed
        if (location.accuracy > 35f || age !in 0L..30_000L) return

        // Use the journey counters’ conservative vehicle-start thresholds.
        // When speed is unavailable, estimate only after a longer baseline and
        // subtract the GPS accuracy to avoid treating position jitter as driving.
        val kmh = if (location.hasSpeed()) {
            pauseSpeedAnchor = null
            location.speed.toDouble() * 3.6
        } else {
            val anchor = pauseSpeedAnchor
            val seconds = anchor?.let { (location.elapsedRealtimeNanos - it.elapsedRealtimeNanos) / 1e9 } ?: 0.0
            when {
                anchor == null || seconds > 30.0 -> {
                    pauseSpeedAnchor = Location(location)
                    Double.NaN
                }
                seconds >= 5.0 -> {
                    pauseSpeedAnchor = Location(location)
                    ((anchor.distanceTo(location) - maxOf(anchor.accuracy, location.accuracy))
                        .coerceAtLeast(0f) / seconds) * 3.6
                }
                else -> return
            }
        }
        val wasArmed = pausePrompt.isArmed()
        val action = pausePrompt.observe(elapsed, kmh, activity.optString("kind", "unknown"),
            location.time - activity.optLong("at", 0L), activity.optInt("confidence", 0))
        if (wasArmed != pausePrompt.isArmed()) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putBoolean(PAUSE_PROMPT_ARMED, pausePrompt.isArmed()).apply()
        }
        when (action) {
            PausePromptPolicy.Action.SHOW -> showPausePrompt()
            PausePromptPolicy.Action.CANCEL ->
                (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).cancel(PAUSE_PROMPT_NOTIFICATION_ID)
            PausePromptPolicy.Action.NONE -> Unit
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
        if (activeService === this) activeService = null
        super.onDestroy()
    }
}



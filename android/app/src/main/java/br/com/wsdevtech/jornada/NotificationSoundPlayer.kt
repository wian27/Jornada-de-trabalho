package br.com.wsdevtech.jornada

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import java.io.File

object NotificationSoundPlayer {
    private const val PREFS = "ws_notification_sound_preferences"
    private const val MAX_AUDIO_BYTES = 2 * 1024 * 1024

    @JvmStatic
    fun save(context: Context, category: String, tone: String, base64: String, mime: String): Boolean {
        val safeCategory = category.filter { it.isLetterOrDigit() || it == '_' }.take(32)
        val safeTone = tone.filter { it.isLetterOrDigit() || it == '_' || it == '-' }.take(24)
        if (safeCategory.isBlank() || safeTone.isBlank()) return false
        val preferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (safeTone == "custom") {
            val bytes = runCatching { Base64.decode(base64, Base64.DEFAULT) }.getOrNull() ?: return false
            if (bytes.isEmpty() || bytes.size > MAX_AUDIO_BYTES || !mime.startsWith("audio/")) return false
            val directory = File(context.filesDir, "notification_sounds")
            if (!directory.exists() && !directory.mkdirs()) return false
            val file = File(directory, "$safeCategory.audio")
            return runCatching {
                file.writeBytes(bytes)
                preferences.edit().putString("$safeCategory.tone", "custom").putString("$safeCategory.path", file.absolutePath).commit()
            }.getOrDefault(false)
        }
        val edit = preferences.edit().putString("$safeCategory.tone", safeTone)
        preferences.getString("$safeCategory.path", null)?.let { runCatching { File(it).delete() } }
        edit.remove("$safeCategory.path")
        return edit.commit()
    }

    @JvmStatic
    fun selected(context: Context, category: String): String =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("$category.tone", "padrao") ?: "padrao"

    @JvmStatic
    fun channelFor(context: Context, base: String, category: String, label: String): String {
        if (selected(context, category) == "padrao" || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return base
        val id = "$base-custom-$category"
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(id) == null) {
            manager.createNotificationChannel(NotificationChannel(id, "$label · toque escolhido", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Usa o toque escolhido nas configurações do aplicativo."
                setSound(null, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build())
                enableVibration(true)
            })
        }
        return id
    }

    @JvmStatic
    fun play(context: Context, category: String) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && !manager.areNotificationsEnabled()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.notificationChannels.any {
                it.id.endsWith("-custom-$category") && it.importance == NotificationManager.IMPORTANCE_NONE
            }) return
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        if (audioManager.ringerMode != AudioManager.RINGER_MODE_NORMAL) return
        when (selected(context, category)) {
            "padrao" -> return
            "custom" -> {
                val path = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("$category.path", null)
                val file = path?.let { File(it) }
                if (file != null && file.isFile && file.length() in 1..MAX_AUDIO_BYTES.toLong()) {
                    runCatching {
                        val player = MediaPlayer()
                        player.setAudioAttributes(AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build())
                        player.setDataSource(file.absolutePath)
                        player.setOnCompletionListener { it.release() }
                        player.setOnErrorListener { it.release(); true }
                        player.setOnPreparedListener { it.start() }
                        player.prepareAsync()
                    }.onSuccess { return }
                }
                playTone(ToneGenerator.TONE_PROP_BEEP, 180)
            }
            "duplo" -> playTone(ToneGenerator.TONE_PROP_ACK, 250)
            "suave" -> playTone(ToneGenerator.TONE_PROP_PROMPT, 220)
            else -> playTone(ToneGenerator.TONE_PROP_BEEP, 160)
        }
    }

    private fun playTone(type: Int, durationMs: Int) {
        runCatching {
            val generator = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 80)
            generator.startTone(type, durationMs)
            Handler(Looper.getMainLooper()).postDelayed({ runCatching { generator.release() } }, durationMs + 100L)
        }
    }
}

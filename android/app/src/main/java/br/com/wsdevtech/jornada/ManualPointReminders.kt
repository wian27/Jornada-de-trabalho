package br.com.wsdevtech.jornada

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import org.json.JSONObject

/** Only scheduling metadata is stored here; no coordinates, journeys or account data. */
object ManualPointReminders {
    const val CHANNEL = "jornada_manual_point_reminders_v1"
    private const val PREFS = "manual_point_reminders"
    private const val ACTION = "br.com.wsdevtech.jornada.MANUAL_POINT_REMINDER"
    private const val NOTIFICATION_ID = 9301

    private data class Cycle(val id: String, val at: Long, val duration: Int, val base: Long,
                             val boot: Int, val delivered: Int)
    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun manager(context: Context) = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    private fun notifications(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    private fun boot(context: Context) = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
    private fun read(context: Context): Cycle? {
        val p = prefs(context)
        val id = p.getString("id", null) ?: return null
        val duration = p.getInt("duration", 0)
        if (!ManualPointReminderPolicy.valid(duration)) return null
        return Cycle(id,p.getLong("at",0),duration,p.getLong("base",0),p.getInt("boot",-1),p.getInt("delivered",0))
    }
    private fun save(context: Context, cycle: Cycle): Boolean = prefs(context).edit()
        .putString("id",cycle.id).putLong("at",cycle.at).putInt("duration",cycle.duration)
        .putLong("base",cycle.base).putInt("boot",cycle.boot).putInt("delivered",cycle.delivered).commit()

    private fun pending(context: Context, id: String, index: Int): PendingIntent {
        val intent = Intent(context, ManualPointReminderReceiver::class.java).setAction(ACTION)
            .setData(Uri.parse("jornada-manual://reminder/$id/$index"))
            .putExtra("id",id).putExtra("index",index)
        return PendingIntent.getBroadcast(context, 9300+index, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    private fun cancelAlarms(context: Context, id: String) {
        for (i in 0 until ManualPointReminderPolicy.COUNT) {
            manager(context).cancel(pending(context,id,i))
        }
    }
    fun exactAllowed(context: Context): Boolean =
        Build.VERSION.SDK_INT < 31 || manager(context).canScheduleExactAlarms()

    fun notificationsAllowed(context: Context): Boolean {
        val nm = notifications(context)
        return (Build.VERSION.SDK_INT < 33 ||
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            nm.areNotificationsEnabled() && nm.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }
    private fun channel(context: Context) {
        notifications(context).createNotificationChannel(NotificationChannel(CHANNEL,
            "Lembretes de ponto manual", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Avisos para bater o ponto novamente, sem monitoramento GPS"
            enableVibration(true)
        })
    }
    @Synchronized fun start(context: Context, id: String, at: Long, duration: Int): Boolean {
        if (!Regex("^[a-zA-Z0-9-]{1,64}$").matches(id) || !ManualPointReminderPolicy.valid(duration) || at <= 0) return false
        val previous = read(context)
        if (previous?.id == id) { refresh(context); return true }
        val age = (System.currentTimeMillis() - at).coerceAtLeast(0L)
        val cycle = Cycle(id,at,duration,SystemClock.elapsedRealtime()-age,boot(context),0)
        if (!save(context,cycle)) return false
        previous?.let { cancelAlarms(context,it.id) }
        notifications(context).cancel(NOTIFICATION_ID)
        channel(context)
        refresh(context)
        return true
    }
    @Synchronized fun stop(context: Context, id: String) {
        val state=read(context) ?: return
        if (state.id != id) return
        if (!prefs(context).edit().clear().commit()) return
        cancelAlarms(context,id)
        notifications(context).cancel(NOTIFICATION_ID)
    }
    private fun normalize(context: Context, cycle: Cycle): Cycle {
        val currentBoot=boot(context)
        if (cycle.boot != currentBoot || cycle.base > SystemClock.elapsedRealtime()) {
            val resumed=cycle.copy(base=SystemClock.elapsedRealtime()-(System.currentTimeMillis()-cycle.at).coerceAtLeast(0L),boot=currentBoot)
            save(context,resumed)
            return resumed
        }
        return cycle
    }
    private fun notify(context: Context,index: Int) {
        if (!notificationsAllowed(context)) return
        channel(context)
        val title = when(index) {
            0 -> "Ponto manual: falta 1 hora"
            1 -> "Ponto manual: faltam 30 minutos"
            else -> "Ponto manual: hora de bater o ponto"
        }
        val message = when(index) {
            0 -> "Falta cerca de 1 hora para o próximo ponto programado. Planeje uma parada segura."
            1 -> "Faltam cerca de 30 minutos para o próximo ponto. Prepare-se para registrar quando estiver parado."
            else -> "O tempo corrido configurado chegou ao fim. Bata o ponto novamente quando estiver em local seguro."
        }
        val open = PendingIntent.getActivity(context, 9310, Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification=Notification.Builder(context,CHANNEL).setContentTitle(title).setContentText(message)
            .setStyle(Notification.BigTextStyle().bigText(message))
            .setContentIntent(open).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setCategory(Notification.CATEGORY_REMINDER).setAutoCancel(true).build()
        try { notifications(context).notify(NOTIFICATION_ID,notification) } catch (_: SecurityException) {}
    }
    /** Reschedule only future alerts. Coalesce delayed alerts to the most relevant one. */
    @Synchronized fun refresh(context: Context) {
        var cycle = read(context)?.let { normalize(context,it) } ?: return
        val elapsed=(SystemClock.elapsedRealtime()-cycle.base).coerceAtLeast(0L)
        val index=ManualPointReminderPolicy.latestDue(cycle.duration,elapsed,cycle.delivered)
        if (index >= 0) {
            val delivered=cycle.delivered or ManualPointReminderPolicy.dueMask(cycle.duration,elapsed)
            val updated=cycle.copy(delivered=delivered)
            if (save(context,updated)) {
                cycle=updated
                notify(context,index)
            }
        }
        val alarms=manager(context)
        for (i in 0 until ManualPointReminderPolicy.COUNT) {
            val delay=ManualPointReminderPolicy.delayMs(cycle.duration,i)
            val pi=pending(context,cycle.id,i)
            if (delay <= 0 || (cycle.delivered and (1 shl i)) != 0 || delay <= elapsed) {
                alarms.cancel(pi)
                continue
            }
            val trigger=cycle.base+delay
            try {
                if (exactAllowed(context)) alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,trigger,pi)
                else alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,trigger,pi)
            } catch (_: SecurityException) {
                alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,trigger,pi)
            }
        }
    }
    @Synchronized fun receive(context: Context,intent: Intent) {
        if (intent.action == ACTION) {
            if (read(context)?.id != intent.getStringExtra("id")) return
        } else if (intent.action !in listOf(Intent.ACTION_BOOT_COMPLETED,Intent.ACTION_MY_PACKAGE_REPLACED,
                AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED)) return
        refresh(context)
    }
    @Synchronized fun status(context: Context): String {
        val state=read(context)
        val result=JSONObject().put("notifications",notificationsAllowed(context))
            .put("exact",exactAllowed(context))
        if (state != null) {
            val cycle=normalize(context,state)
            result.put("id",cycle.id).put("minutes",cycle.duration)
                .put("elapsed", (SystemClock.elapsedRealtime()-cycle.base).coerceAtLeast(0L))
                .put("delivered",cycle.delivered)
        }
        return result.toString()
    }
}
class ManualPointReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        ManualPointReminders.receive(context,intent)
    }
}

package br.com.wsdevtech.jornada

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.ActivityRecognitionResult

class ActivityRecognitionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION = "br.com.wsdevtech.jornada.ACTIVITY_RECOGNIZED"
        const val PREFS = "jornada_activity_recognition"
        const val KIND = "kind"
        const val AT = "at"
        const val CONFIDENCE = "confidence"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val result = ActivityRecognitionResult.extractResult(intent) ?: return
        val activity = result.mostProbableActivity
        val kind = when (activity.type) {
            0 -> "vehicle" // IN_VEHICLE
            1 -> "on_foot" // ON_FOOT
            2 -> "walking" // WALKING
            3 -> "bicycle" // ON_BICYCLE
            5 -> "still" // STILL
            else -> "unknown"
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KIND, kind)
            .putLong(AT, System.currentTimeMillis())
            .putInt(CONFIDENCE, activity.confidence)
            .apply()
    }
}

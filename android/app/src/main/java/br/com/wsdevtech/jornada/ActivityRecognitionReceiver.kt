package br.com.wsdevtech.jornada

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.ActivityRecognitionResult
import com.google.android.gms.location.DetectedActivity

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
            DetectedActivity.IN_VEHICLE -> "vehicle"
            DetectedActivity.ON_FOOT -> "on_foot"
            DetectedActivity.WALKING -> "walking"
            DetectedActivity.RUNNING -> "running"
            DetectedActivity.ON_BICYCLE -> "bicycle"
            DetectedActivity.STILL -> "still"
            else -> "unknown"
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KIND, kind)
            .putLong(AT, result.time)
            .putInt(CONFIDENCE, activity.confidence)
            .apply()
    }
}


package br.com.wsdevtech.jornada;

/** State machine for the native stop reminder; independent of screen lifecycle. */
public final class PausePromptPolicy {
    public enum Action { NONE, SHOW, CANCEL }
    private static final long STOP_MS = 300_000L;
    private static final long DRIVE_MS = 6_000L;
    private static final long GPS_GAP_MS = 30_000L;
    private boolean armed;
    private long lastFix = -1;
    private long stationarySince = -1;
    private long movingSince = -1;

    public PausePromptPolicy(boolean armed) {
        this.armed = armed;
    }

    public boolean isArmed() { return armed; }

    /** A confirmed stop (or the end of tracking) stays acknowledged until driving resumes. */
    public void acknowledge(long elapsed) {
        armed = false;
        lastFix = elapsed;
        stationarySince = movingSince = -1;
    }

    public Action observe(long elapsed, double kmh, String activity, long activityAgeMs, int confidence) {
        if (elapsed <= lastFix) return Action.NONE;
        if (lastFix >= 0 && elapsed - lastFix > GPS_GAP_MS) {
            stationarySince = movingSince = -1;
        }
        lastFix = elapsed;
        boolean recent = activityAgeMs >= 0 && activityAgeMs <= 15_000L;
        boolean nonVehicle = recent && confidence >= 60 &&
                ("walking".equals(activity) || "on_foot".equals(activity) ||
                 "running".equals(activity) || "bicycle".equals(activity));
        boolean vehicle = recent && confidence >= 75 && "vehicle".equals(activity);
        boolean hasSpeed = Double.isFinite(kmh) && kmh >= 0;
        boolean moving = !nonVehicle && hasSpeed && kmh >= (vehicle ? 10 : 18);
        boolean stopped = nonVehicle || (hasSpeed && kmh <= 3.6);
        if (moving) {
            stationarySince = -1;
            if (movingSince < 0) movingSince = elapsed;
            if (!armed && elapsed - movingSince >= DRIVE_MS) {
                armed = true;
                return Action.CANCEL;
            }
        } else {
            movingSince = -1;
            if (!armed || !stopped) {
                stationarySince = -1;
            } else {
                if (stationarySince < 0) stationarySince = elapsed;
                if (elapsed - stationarySince >= STOP_MS) {
                    armed = false;
                    stationarySince = -1;
                    return Action.SHOW;
                }
            }
        }
        return Action.NONE;
    }
}

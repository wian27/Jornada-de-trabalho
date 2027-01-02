package br.com.wsdevtech.jornada;

/** Pure timing policy, in elapsed minutes, separate from GPS and its driving rules. */
public final class ManualPointReminderPolicy {
    public static final int DEFAULT_MINUTES = 330;
    public static final int MAX_MINUTES = 7 * 24 * 60;
    public static final int COUNT = 3;
    private static final int[] EARLY = {60, 30, 0};

    private ManualPointReminderPolicy() {}
    public static boolean valid(int minutes) {
        return minutes >= 1 && minutes <= MAX_MINUTES;
    }
    public static long delayMs(int minutes, int index) {
        if (!valid(minutes) || index < 0 || index >= COUNT) return -1;
        int delay = minutes - EARLY[index];
        return delay > 0 ? delay * 60000L : -1;
    }
    public static int dueMask(int minutes, long elapsed) {
        int mask = 0;
        for (int i = 0; i < COUNT; ++i) {
            long delay = delayMs(minutes, i);
            if (delay > 0 && elapsed >= delay) mask |= 1 << i;
        }
        return mask;
    }
    public static int latestDue(int minutes, long elapsed, int delivered) {
        int pending = dueMask(minutes, elapsed) & ~delivered;
        for (int i = COUNT - 1; i >= 0; --i) if ((pending & (1 << i)) != 0) return i;
        return -1;
    }
}

import br.com.wsdevtech.jornada.PausePromptPolicy;
import br.com.wsdevtech.jornada.PausePromptPolicy.Action;

public class PausePromptPolicyTest {
    static void expect(boolean value, String name) {
        if (!value) throw new AssertionError(name);
    }
    static int sample(PausePromptPolicy p, long from, long to, double speed, String activity, long age, int confidence) {
        int shows = 0;
        for (long t = from; t <= to; t += 2_000) {
            if (p.observe(t, speed, activity, age, confidence) == Action.SHOW) shows++;
        }
        return shows;
    }
    static void drive(PausePromptPolicy p, long t) {
        sample(p,t,t+6_000,25,"vehicle",0,95);
        expect(p.isArmed(),"confirmed vehicle motion should arm reminders");
    }
    public static void main(String[] args) {
        PausePromptPolicy p = new PausePromptPolicy(false);
        expect(sample(p,0,310_000,0,"still",0,95)==0,"no reminder before driving");
        drive(p,320_000);
        expect(sample(p,330_000,628_000,0,"still",0,95)==0,"no alert before five minutes");
        expect(p.observe(630_000,0,"still",0,95)==Action.SHOW,"first stop alert");
        expect(sample(p,632_000,950_000,0,"still",0,95)==0,"no repeated reminder");
        p.acknowledge(951_000);
        expect(sample(p,952_000,990_000,7,"vehicle",0,95)==0,"walking speed with inaccurate vehicle classification");
        expect(sample(p,992_000,1030_000,25,"running",0,95)==0,"foot activity vetoes high speed");
        expect(sample(p,1032_000,1350_000,0,"still",0,95)==0,"same stop after walking");
        p = new PausePromptPolicy(p.isArmed());
        expect(sample(p,1352_000,1670_000,0,"still",0,95)==0,"service recreation retains acknowledgement");
        expect(sample(p,1672_000,1680_000,12,"vehicle",16_000,95)==0 && !p.isArmed(),"stale classification");
        expect(sample(p,1682_000,1684_000,25,"unknown",0,0)==0 && !p.isArmed(),"short GPS spike");
        expect(sample(p,1686_000,2000_000,0,"still",0,95)==0,"no rearm from a spike");
        drive(p,2002_000);
        expect(sample(p,2010_000,2310_000,0,"still",0,95)==1,"new stop after real driving");
        drive(p,2320_000);
        p.acknowledge(2330_000); // Driver classifies a stop before the reminder.
        expect(sample(p,2332_000,2650_000,0,"still",0,95)==0,"confirmed stop before five minutes");
        drive(p,2660_000);
        expect(sample(p,2670_000,2790_000,0,"still",0,95)==0,"partial stop");
        expect(sample(p,2850_000,3148_000,0,"still",0,95)==0,"GPS gap cannot establish continuous stop");
        expect(p.observe(3150_000,0,"still",0,95)==Action.SHOW,"new five-minute continuous stop after GPS gap");
        System.out.println("PausePromptPolicy: 17 checks passed");
    }
}

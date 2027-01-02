import br.com.wsdevtech.jornada.ManualPointReminderPolicy;
public class ManualPointReminderPolicyTest {
    private static long min(int m){return m*60000L;}
    private static void check(boolean condition,String message){if(!condition)throw new AssertionError(message);}
    public static void main(String[] args){
        var defaults=ManualPointReminderPolicy.DEFAULT_MINUTES;
        check(defaults==330,"default 5h30");
        check(ManualPointReminderPolicy.delayMs(defaults,0)==min(270),"4h30");
        check(ManualPointReminderPolicy.delayMs(defaults,1)==min(300),"5h");
        check(ManualPointReminderPolicy.delayMs(defaults,2)==min(330),"5h30");
        check(ManualPointReminderPolicy.dueMask(defaults,min(270)-1)==0,"early");
        check(ManualPointReminderPolicy.dueMask(defaults,min(270))==1,"first");
        check(ManualPointReminderPolicy.dueMask(defaults,min(300))==3,"second");
        check(ManualPointReminderPolicy.latestDue(defaults,min(330),0)==2,"coalesce missed alarms");
        check(ManualPointReminderPolicy.latestDue(defaults,min(330),7)==-1,"no duplicate");
        check(ManualPointReminderPolicy.delayMs(480,0)==min(420),"custom 8h: 7h");
        check(ManualPointReminderPolicy.delayMs(480,1)==min(450),"custom 8h: 7h30");
        check(ManualPointReminderPolicy.delayMs(480,2)==min(480),"custom 8h: 8h");
        check(ManualPointReminderPolicy.delayMs(45,0)==-1,"omit impossible warning");
        check(ManualPointReminderPolicy.delayMs(45,1)==min(15),"45m: 15m");
        check(ManualPointReminderPolicy.delayMs(20,0)==-1 && ManualPointReminderPolicy.delayMs(20,1)==-1,"only final");
        check(ManualPointReminderPolicy.delayMs(0,2)==-1,"invalid zero");
        check(!ManualPointReminderPolicy.valid(10081),"bound");
        System.out.println("ManualPointReminderPolicy: 17 assertions passed.");
    }
}

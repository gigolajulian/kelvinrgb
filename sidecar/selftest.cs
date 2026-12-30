// Test harness for pump.cs, built by test/sidecar.test.js with Windows' csc. Never shipped.
// Fake fans: "set" touches one, restoreAll prints how many went back. Modes:
//   pump <watchdogMs>   run the real loop; "crash" makes the next tick throw, "child <pid> <name>" sets the OpenRGB stand-in
//   pump <watchdogMs> <stuckMs> <file>   the same, and also writes what happened to a file, for when nobody reads stdout;
//                       "hang" makes the next tick never return, "flood" makes every tick print 20 KB
//   num <value>         print a sensor value the way the tick sends it
//   boot <uptimeMs>     print the boot time pump.cs works out, as UTC ticks
//   drift <sw> <held> <want> <read>   print whether a set header has drifted (Pump.Drifted)
using System;
using System.IO;
using System.Threading;

static class SelfTest
{
    static int touched;

    static int Main(string[] args)
    {
        if (args[0] == "drift")
        {
            // software, held, want, read ("-" for no reading)
            Console.WriteLine(Pump.Drifted(args[1] == "1", float.Parse(args[2]), float.Parse(args[3]), args[4] == "-" ? (float?)null : float.Parse(args[4])));
            return 0;
        }
        if (args[0] == "boot")
        {
            Console.WriteLine(Pump.BootTime(new DateTime(2026, 1, 31, 0, 0, 0, DateTimeKind.Utc), ulong.Parse(args[1])).Ticks);
            return 0;
        }
        if (args[0] == "num")
        {
            Console.WriteLine(new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new { value = Pump.Num(double.Parse(args[1], System.Globalization.CultureInfo.InvariantCulture), 2) }));
            return 0;
        }
        bool crash = false, hang = false, flood = false;
        string file = args.Length > 3 ? args[3] : null;
        Action<string> say = delegate (string m) { if (file != null) File.AppendAllText(file, m + "\n"); Pump.Out(m); };
        Action<string> log = delegate (string m) { say("log " + m); };
        Action restoreAll = delegate { if (touched > 0) say("restored " + touched); touched = 0; };
        Pump.Guard(restoreAll, log);
        say("ready");
        Pump.Run(
            delegate (string line) { if (line == "set") Interlocked.Increment(ref touched); if (line == "crash") crash = true; if (line == "hang") hang = true; if (line == "flood") flood = true; if (line.StartsWith("child ")) { var a = line.Split(' '); Pump.ChildPid = int.Parse(a[1]); Pump.ChildName = a[2]; } },
            restoreAll,
            delegate { return touched; },
            delegate { if (crash) throw new InvalidOperationException("boom"); if (hang) Thread.Sleep(Timeout.Infinite); if (flood) for (int i = 0; i < 20; i++) Pump.Out(new string('x', 20000)); },
            log,
            int.Parse(args[1]),
            delegate (bool appAlive) { say("stuck, app " + (appAlive ? "alive" : "gone")); Pump.Flush(); System.Diagnostics.Process.GetCurrentProcess().Kill(); },
            args.Length > 2 ? int.Parse(args[2]) : 60000);
        say("exit");
        return 0;
    }
}

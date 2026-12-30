// The sidecar's safety loop, kept apart from LibreHardwareMonitor so test/sidecar.test.js can compile and run it
// alone (sidecar/selftest.cs) with fake fans. sidecar.cs hands in the real fan actions.
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

static class Pump
{
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();

    // Uptime as 64-bit ms: Environment.TickCount wraps after 24.9 days, which made a later restart look like a new boot.
    public static DateTime BootTime() { return BootTime(DateTime.UtcNow, GetTickCount64()); }
    // LibreHardwareMonitor skips the write when asked for the duty it already holds, so a header the BIOS or another
    // tool overwrote would stay wrong. True when the header reads more than 3 points off a duty we already set.
    public static bool Drifted(bool software, float held, float want, float? read) { return software && held == want && read.HasValue && Math.Abs(read.Value - want) > 3; }
    public static DateTime BootTime(DateTime utcNow, ulong uptimeMs) { return utcNow - TimeSpan.FromMilliseconds(uptimeMs); }

    // Lines for the app leave through their own thread. If the app hangs, nobody reads the pipe and a write blocks at
    // 64 KB: only that thread may wait, never the loop that holds the watchdog. A full queue drops lines.
    static readonly BlockingCollection<string> outbox = new BlockingCollection<string>(64);
    static int unsent;
    static Pump()
    {
        var writer = new Thread(delegate ()
        {
            foreach (string line in outbox.GetConsumingEnumerable())
            {
                try { Console.Out.WriteLine(line); Console.Out.Flush(); } catch { }
                Interlocked.Decrement(ref unsent);
            }
        });
        writer.IsBackground = true;
        writer.Start();
    }
    public static void Out(string line)
    {
        Interlocked.Increment(ref unsent);
        if (!outbox.TryAdd(line)) Interlocked.Decrement(ref unsent);
    }
    // Last words before the process ends, at most half a second.
    public static void Flush()
    {
        for (int i = 0; i < 50 && Interlocked.CompareExchange(ref unsent, 0, 0) > 0; i++) Thread.Sleep(10);
    }

    // A sensor value for the JSON: NaN and infinity are not JSON and would cost the app the whole tick, so they go out as null.
    public static object Num(double v, int digits) { return double.IsNaN(v) || double.IsInfinity(v) ? null : (object)Math.Round(v, digits); }

    // Exception or process exit -> fans back.
    public static void Guard(Action restoreAll, Action<string> log)
    {
        AppDomain.CurrentDomain.UnhandledException += delegate (object s, UnhandledExceptionEventArgs e)
        {
            log("crash: " + e.ExceptionObject);
            restoreAll();
            Flush();
        };
        AppDomain.CurrentDomain.ProcessExit += delegate { restoreAll(); Flush(); };
        Console.CancelKeyPress += delegate { restoreAll(); };
    }

    // The OpenRGB server the app started (0 = none). Stopped when stdin closes while it is still set: the app crashed
    // or was killed. The app sets it back to 0 before a planned stop, so quit and the Apex guard keep their own order.
    public static int ChildPid;
    public static string ChildName = "OpenRGB";

    static void StopChild(Action<string> log)
    {
        if (ChildPid <= 0) return;
        try
        {
            var p = Process.GetProcessById(ChildPid);
            // by PID and name together, so a reused PID never kills something else
            if (!string.Equals(p.ProcessName, ChildName, StringComparison.OrdinalIgnoreCase)) return;
            p.Kill();
            log("app gone: stopped the OpenRGB server it started");
        }
        catch (Exception ex) { log("app gone: OpenRGB not stopped: " + ex.Message); }
    }

    // Reads lines from stdin and hands each to handle. stdin closed (the app quit or was killed) -> restoreAll, StopChild, return.
    // No line for watchdogMs while touched() > 0 (the app hung) -> restoreAll. tick runs about once a second.
    // This loop itself stuck for stuckMs (a hardware read that never returns) -> stuck(app still talking), from another
    // thread. stuck must not touch the hardware: the hung read may hold its lock.
    public static void Run(Action<string> handle, Action restoreAll, Func<int> touched, Action tick, Action<string> log, int watchdogMs, Action<bool> stuck, int stuckMs)
    {
        int beat = 0, heard = 0;
        bool done = false;
        var inbox = new ConcurrentQueue<string>();
        var eof = new ManualResetEventSlim();
        var reader = new Thread(delegate ()
        {
            string line;
            while ((line = Console.In.ReadLine()) != null) { inbox.Enqueue(line); Interlocked.Increment(ref heard); }
            eof.Set();
        });
        reader.IsBackground = true;
        reader.Start();

        var dog = new Thread(delegate ()
        {
            // Counts its own rounds, not clock time, so a PC waking from sleep does not look like a hang.
            for (int seen = -1, missed = 0, heardAt = 0; !Volatile.Read(ref done); Thread.Sleep(100))
            {
                int now = Volatile.Read(ref beat);
                if (now != seen) { seen = now; missed = 0; heardAt = Volatile.Read(ref heard); continue; }
                if (++missed * 100 < stuckMs) continue;
                bool appAlive = !eof.IsSet && Volatile.Read(ref heard) != heardAt;
                log("hardware read stuck for " + stuckMs / 1000.0 + " s, handing over to a fresh sidecar");
                if (eof.IsSet) StopChild(log);
                Flush();
                stuck(appAlive);
                return;
            }
        });
        dog.IsBackground = true;
        dog.Start();

        var lastMsg = Stopwatch.StartNew();
        var lastTry = Stopwatch.StartNew(); // a restore that failed is tried again once a second
        var lastTick = Stopwatch.StartNew();
        while (true)
        {
            Interlocked.Increment(ref beat);
            string line;
            while (inbox.TryDequeue(out line))
            {
                lastMsg.Restart();
                try { handle(line); } catch (Exception ex) { log("message failed: " + ex.Message); }
            }
            if (eof.IsSet && inbox.IsEmpty) { restoreAll(); StopChild(log); Volatile.Write(ref done, true); return; }
            if (lastMsg.ElapsedMilliseconds > watchdogMs && touched() > 0 && lastTry.ElapsedMilliseconds >= 1000)
            {
                lastTry.Restart();
                log("watchdog: app silent for " + watchdogMs / 1000.0 + " s, fans back to BIOS");
                restoreAll();
            }
            if (lastTick.ElapsedMilliseconds >= 1000)
            {
                lastTick.Restart();
                tick();
            }
            Thread.Sleep(50);
        }
    }
}

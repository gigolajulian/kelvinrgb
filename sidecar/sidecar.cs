// KelvinRGB sensor + fan sidecar. Talks JSON lines over stdio to the Electron app.
// Built with the .NET Framework csc.exe that ships with Windows (C# 5), see build.ps1.
//
// In:  {"cmd":"ping"} | {"cmd":"set","id":"/lpc/nct6798d/0/control/1","duty":45} | {"cmd":"auto","id":"..."} | {"cmd":"autoAll"}
//      | {"cmd":"hue","ch":0,"rgb":[r,g,b,...]} paints one NZXT hub lighting channel
// Out: {"type":"ready",...} | {"type":"tick","hw":[...],"controls":[...]} | {"type":"log","msg":"..."}
//
// Safety:
//  - duty is clamped to [floor, 100]; floor comes from --floor (default 25).
//  - no message from the app for 5 s, stdin closed, exception, or process exit -> every fan we touched goes back to BIOS.
//  - a hardware read stuck for 10 s: nothing in this process can be trusted to write a fan any more, so it kills itself.
//    The app starts "sidecar.exe --rescue" for any sidecar that died badly; with the app gone, the stuck sidecar starts it.
//  - --rescue: a fresh process that only opens the motherboard and the NZXT hub, sets every fan in the marker to 100%, exits.
//  - a marker file lists fans in software mode. If a previous sidecar was hard-killed (marker left behind,
//    same boot), "back to BIOS" is not reliable, so those fans are held at 100% instead until reboot.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Web.Script.Serialization;
using LibreHardwareMonitor.Hardware;
using HidSharp;

static class Program
{
    static void Main(string[] args)
    {
        string libDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "lib");
        // Load our copies of dependencies whatever version is asked for (stands in for binding redirects).
        // Registered before Core is touched, since Core's fields reference LibreHardwareMonitorLib types.
        AppDomain.CurrentDomain.AssemblyResolve += delegate (object s, ResolveEventArgs e)
        {
            string p = Path.Combine(libDir, new AssemblyName(e.Name).Name + ".dll");
            return File.Exists(p) ? Assembly.LoadFrom(p) : null;
        };
        if (Array.IndexOf(args, "--rescue") >= 0) { Environment.ExitCode = Core.Rescue(); return; }
        int floor = 25;
        for (int i = 0; i < args.Length - 1; i++)
            if (args[i] == "--floor") floor = Math.Max(20, Math.Min(100, int.Parse(args[i + 1])));
        Core.Run(floor);
    }
}

static class Core
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly object OutLock = new object();
    static readonly object FanLock = new object();
    static readonly Dictionary<string, ISensor> Controls = new Dictionary<string, ISensor>();
    static readonly HashSet<string> Touched = new HashSet<string>();
    static Computer computer;
    static NzxtHub hub; // NZXT fan hub, when one is connected (case fans often sit on it, not on the board)
    static int floor = 25;
    static bool unclean;
    static readonly string markerPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "KelvinRGB", "fans-in-software-mode.txt");
    static Mutex bus; // LibreHardwareMonitor's own lock on the fan chip

    public static void Run(int floorArg)
    {
        floor = floorArg;
        Directory.CreateDirectory(Path.GetDirectoryName(markerPath));

        Pump.Guard(RestoreAll, Log);

        // The fans first: a killed sidecar's fans must not wait for the ~10 s CPU and GPU scan, or for one that hangs.
        OpenFans();
        CheckMarker();
        computer.IsCpuEnabled = true;
        computer.IsMemoryEnabled = true;
        computer.IsGpuEnabled = true;
        computer.IsControllerEnabled = true;
        Update();
        FindControls();

        Emit(new Dictionary<string, object> {
            { "type", "ready" }, { "floor", floor }, { "unclean", unclean },
            { "admin", new System.Security.Principal.WindowsPrincipal(System.Security.Principal.WindowsIdentity.GetCurrent()).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator) },
            { "controls", Controls.Count + (hub != null ? 3 : 0) }
        });

        Pump.Run(Handle, RestoreAll, delegate { return Touched.Count; }, delegate { FindHub(); Update(); EmitTick(); }, Log, 5000, Stuck, 10000);
        if (Touched.Count > 0) Environment.ExitCode = 1; // a fan did not take its restore: the app starts a rescue
    }

    static void OpenFans()
    {
        computer = new Computer { IsMotherboardEnabled = true };
        computer.Open();
        try { bus = Mutex.OpenExisting("Global\\Access_ISABUS.HTP.Method"); } catch (Exception ex) { Log("hardware bus lock: " + ex.Message); }
        Update();
        FindControls();
        try { hub = NzxtHub.Open(Log); } catch (Exception ex) { Log("nzxt hub: " + ex.Message); }
    }

    // Right after the PC wakes, the hub may not be back on USB yet: look again every 5 s for the first minute.
    static int hubLooks;
    static void FindHub()
    {
        if (hub != null || ++hubLooks > 60 || hubLooks % 5 != 0) return;
        try { hub = NzxtHub.Open(delegate { }); } catch (Exception) { }
        if (hub != null) Log("nzxt hub: found " + hub.Name);
    }

    static void FindControls()
    {
        foreach (IHardware hw in AllHardware())
            foreach (ISensor s in hw.Sensors)
                if (s.SensorType == SensorType.Control && s.Control != null && IsBoardFan(hw))
                    Controls[s.Identifier.ToString()] = s;
    }

    // LibreHardwareMonitor waits 10 ms for the fan chip and then skips a write without saying so. Take its lock first
    // (a thread may take it twice) and fail loudly, so a fan is never counted as handed back when it was not.
    static void WithBus(Action write)
    {
        if (bus == null) { write(); return; }
        bool got;
        try { got = bus.WaitOne(2000); } catch (AbandonedMutexException) { got = true; } // its holder was killed
        if (!got) throw new TimeoutException("the hardware bus is busy");
        try { write(); } finally { bus.ReleaseMutex(); }
    }

    // 99.5 first: asked for the 100 it already holds, the library would skip the write.
    static void FullSpeed(ISensor s) { WithBus(delegate { s.Control.SetSoftware(99.5f); s.Control.SetSoftware(100); }); }

    // Kill, not Exit: Exit would run the restore in here and take the fans off the marker the rescue works from.
    static void Stuck(bool appAlive)
    {
        try { if (!appAlive) Process.Start(new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "--rescue") { UseShellExecute = false, CreateNoWindow = true }); }
        finally { Process.GetCurrentProcess().Kill(); }
    }

    // Full speed for every fan a dead sidecar left in software mode. 0 = done, or nothing to do. The marker stays, so
    // the next sidecar holds them too.
    public static int Rescue()
    {
        string[] ids = MarkerIds();
        if (ids == null || ids.Length == 0) return 0;
        var limit = new Thread(delegate () { Thread.Sleep(30000); Process.GetCurrentProcess().Kill(); });
        limit.IsBackground = true;
        limit.Start();
        OpenFans();
        bool all = false;
        for (int i = 0; i < 10 && !all; i++)
        {
            all = true;
            foreach (string id in ids)
            {
                ISensor s;
                try
                {
                    if (NzxtHub.Has(id)) { if (hub == null) all = false; else hub.Set(id, 100); continue; }
                    if (!Controls.TryGetValue(id, out s)) { all = false; continue; }
                    FullSpeed(s);
                }
                catch (Exception) { all = false; }
            }
            Thread.Sleep(500);
            Update();
            FindControls();
            foreach (string id in ids) { ISensor s; if (Controls.TryGetValue(id, out s) && !(s.Value >= 95)) all = false; } // read it back
        }
        return all ? 0 : 1;
    }

    static void Handle(string line)
    {
        Dictionary<string, object> m;
        try { m = Json.Deserialize<Dictionary<string, object>>(line); }
        catch (Exception ex) { Log("bad json: " + ex.Message); return; }
        string cmd = m.ContainsKey("cmd") ? m["cmd"] as string : null;
        try
        {
            lock (FanLock)
            {
                if (cmd == "set") SetDuty(m["id"] as string, Convert.ToDouble(m["duty"]));
                else if (cmd == "auto") Restore(m["id"] as string);
            }
            if (cmd == "autoAll") RestoreAll();
            else if (cmd == "hue" && hub != null) hub.Paint(Convert.ToInt32(m["ch"]), (System.Collections.IEnumerable)m["rgb"]);
            else if (cmd == "openrgb") Pump.ChildPid = Convert.ToInt32(m["pid"]); // the OpenRGB server the app started, 0 before a planned stop
        }
        catch (Exception ex) { Log(cmd + " failed: " + ex.Message); }
    }

    static bool IsBoardFan(IHardware hw)
    {
        // Only Super I/O (motherboard headers). GPU fans stay with the driver.
        return hw.HardwareType == HardwareType.SuperIO;
    }

    static IEnumerable<IHardware> AllHardware()
    {
        foreach (IHardware h in computer.Hardware)
        {
            yield return h;
            foreach (IHardware sub in h.SubHardware) yield return sub;
        }
    }

    static void Update()
    {
        foreach (IHardware h in computer.Hardware)
        {
            h.Update();
            foreach (IHardware sub in h.SubHardware) sub.Update();
        }
    }

    static void SetDuty(string id, double duty)
    {
        ISensor s;
        float v = (float)Math.Max(floor, Math.Min(100, duty));
        bool onHub = hub != null && NzxtHub.Has(id);
        if (!onHub && (id == null || !Controls.ContainsKey(id))) { Log("unknown control " + id); return; }
        if (Touched.Add(id)) WriteMarker(); // before the write: a kill in between must leave a trace
        if (onHub) hub.Set(id, (int)Math.Round(v));
        else
        {
            s = Controls[id];
            // Nudge by a hundredth so the library writes again; the register gets the same byte.
            if (Pump.Drifted(s.Control.ControlMode == ControlMode.Software, s.Control.SoftwareValue, v, s.Value)) { Log("reasserting " + s.Name + ": read " + s.Value + "%, want " + v + "%"); v += 0.01f; }
            WithBus(delegate { s.Control.SetSoftware(v); });
        }
    }

    static void Restore(string id)
    {
        ISensor s;
        if (hub != null && NzxtHub.Has(id)) { hub.Set(id, 100); Touched.Remove(id); WriteMarker(); return; } // the hub has no BIOS: its own default is 100%
        if (id == null || !Controls.TryGetValue(id, out s)) return;
        if (unclean) FullSpeed(s); // BIOS state was lost with the killed sidecar: hold full speed
        else WithBus(s.Control.SetDefault);
        Touched.Remove(id);
        WriteMarker();
    }

    static void RestoreAll()
    {
        lock (FanLock)
        {
            foreach (string id in Touched.ToList())
            {
                try { Restore(id); } catch (Exception ex) { Log("restore failed " + id + ": " + ex.Message); }
            }
        }
    }

    // Marker: line 1 = boot time ticks, line 2 = clean|unclean, then one control id per line.
    // "unclean" sticks until reboot: once BIOS state is lost, every later restore means 100%.
    static void WriteMarker()
    {
        if (Touched.Count == 0 && !unclean) { try { File.Delete(markerPath); } catch { } return; }
        var lines = new List<string> { BootTime().Ticks.ToString(), unclean ? "unclean" : "clean" };
        lines.AddRange(Touched);
        File.WriteAllLines(markerPath, lines);
    }

    // The fans the last sidecar left in software mode, null when there is no marker from this boot. Sets unclean.
    static string[] MarkerIds()
    {
        if (!File.Exists(markerPath)) return null;
        string[] lines = File.ReadAllLines(markerPath);
        long ticks;
        bool sameBoot = lines.Length > 0 && long.TryParse(lines[0], out ticks) && Math.Abs(ticks - BootTime().Ticks) < TimeSpan.FromMinutes(1).Ticks;
        if (!sameBoot) { File.Delete(markerPath); return null; } // a reboot gave the BIOS its fans back
        unclean = lines.Length > 2 || (lines.Length > 1 && lines[1] == "unclean");
        return lines.Skip(2).ToArray();
    }

    static void CheckMarker()
    {
        string[] ids = MarkerIds();
        if (ids == null) return;
        foreach (string id in ids)
        {
            ISensor s = null;
            bool onHub = hub != null && NzxtHub.Has(id);
            Touched.Add(id); // one that can't be reached yet stays on the marker
            if (!onHub && !Controls.TryGetValue(id, out s)) { Log("fan left behind can't be reached: " + id); continue; }
            try { if (onHub) hub.Set(id, 100); else FullSpeed(s); } catch (Exception ex) { Log("full speed failed " + id + ": " + ex.Message); }
        }
        WriteMarker();
        if (unclean) Log("previous sidecar exited without restoring fans; holding them at 100% until reboot or until the app sets a curve");
    }

    static DateTime BootTime() { return Pump.BootTime(); }

    static void EmitTick()
    {
        var hws = new List<object>();
        foreach (IHardware h in AllHardware())
        {
            var sensors = new List<object>();
            foreach (ISensor s in h.Sensors)
            {
                if (!s.Value.HasValue) continue;
                sensors.Add(new Dictionary<string, object> {
                    { "id", s.Identifier.ToString() }, { "name", s.Name }, { "type", s.SensorType.ToString() },
                    { "index", s.Index }, { "value", Pump.Num(s.Value.Value, 2) }
                });
            }
            hws.Add(new Dictionary<string, object> {
                { "id", h.Identifier.ToString() }, { "name", h.Name }, { "type", h.HardwareType.ToString() }, { "sensors", sensors }
            });
        }
        var controls = new List<object>();
        foreach (var kv in Controls)
        {
            ISensor s = kv.Value;
            controls.Add(new Dictionary<string, object> {
                { "id", kv.Key }, { "name", s.Name }, { "hw", s.Hardware.Name }, { "index", s.Index },
                { "value", (s.Value.HasValue ? Pump.Num(s.Value.Value, 1) : null) ?? -1 },
                { "mode", s.Control.ControlMode.ToString() }, { "ours", Touched.Contains(kv.Key) }
            });
        }
        if (hub != null)
        {
            var rpms = new List<object>();
            for (int i = 0; i < 3; i++)
            {
                if (hub.Mode[i] == 0) continue; // nothing plugged into this channel
                string id = NzxtHub.Prefix + (i + 1);
                rpms.Add(new Dictionary<string, object> { { "id", id + "/rpm" }, { "name", "Fan " + (i + 1) }, { "type", "Fan" }, { "index", i + 1 }, { "value", hub.Rpm[i] } });
                controls.Add(new Dictionary<string, object> {
                    { "id", id }, { "name", "Hub fan " + (i + 1) }, { "hw", hub.Name }, { "index", i + 1 }, { "value", hub.Duty[i] },
                    { "mode", hub.Mode[i] == 2 ? "PWM" : "DC" }, { "ours", Touched.Contains(id) }, { "kind", "hub" }
                });
            }
            hws.Add(new Dictionary<string, object> { { "id", "/nzxt" }, { "name", hub.Name }, { "type", "FanController" }, { "sensors", rpms }, { "rgb", hub.RgbLeds } });
        }
        Emit(new Dictionary<string, object> { { "type", "tick" }, { "unclean", unclean }, { "hw", hws }, { "controls", controls } });
    }

    static void Log(string msg)
    {
        Emit(new Dictionary<string, object> { { "type", "log" }, { "msg", msg } });
    }

    static void Emit(object o)
    {
        lock (OutLock)
        {
            try { Pump.Out(Json.Serialize(o)); } catch { }
        }
    }
}

// NZXT Smart Device V2 and RGB & Fan Controller: three fan channels over HID.
// Protocol from liquidctl (driver/smart_device.py, SmartDevice2): 64-byte reports, the first byte is the report id.
//   60 02 01 E8 01 01 E8 01   start status reports every 0.5 s
//   67 02 ...                 status: channel mode at 16.. (0 none, 1 DC, 2 PWM), rpm u16le at 24.., duty % at 40..
//   62 01 <1<<ch> d1 d2 d3    fixed duty for one channel
// Lighting (Hue 2 protocol, as in OpenRGB's NZXTHue2Controller):
//   20 03 -> 21 03 ...        accessory ids per lighting channel, 6 slots from offset 0x0F
//   22 1g <1<<ch> 00 GRB*20   direct colours for LEDs 20g..20g+19, then 22 A0 ... applies them
// OpenRGB 1.1 miscounts the channels on this PC (28 and 0 LEDs for a 10-LED strip and two Aer RGB 2 fans),
// so the sidecar reads the accessory list itself and paints the hub, and the app skips it in OpenRGB.
class NzxtHub
{
    public const string Prefix = "/nzxt/fan/";
    static readonly int[] Pids = { 0x2006, 0x200d, 0x200f, 0x2009, 0x200e, 0x2010, 0x2011, 0x2019, 0x201f, 0x2020 };
    public readonly int[] Rpm = new int[3], Duty = new int[3], Mode = new int[3];
    public readonly int[] RgbLeds = new int[3]; // LEDs per lighting channel, from the accessory list
    public string Name;
    HidStream stream;
    int outLen, inLen;
    volatile bool down; // unplugged or reset, waiting to be opened again

    public static NzxtHub Open(Action<string> log)
    {
        var h = new NzxtHub();
        if (!h.Connect(log)) return null;
        var t = new Thread(delegate () { h.ReadLoop(log); });
        t.IsBackground = true;
        t.Start();
        return h;
    }

    bool Connect(Action<string> log)
    {
        foreach (HidDevice d in DeviceList.Local.GetHidDevices(0x1e71))
        {
            if (Array.IndexOf(Pids, d.ProductID) < 0) continue;
            HidStream s;
            if (!d.TryOpen(out s)) { log("nzxt hub: could not open " + d.ProductID.ToString("x4")); continue; }
            s.ReadTimeout = 2000;
            lock (this)
            {
                if (stream != null) stream.Dispose();
                stream = s; outLen = d.GetMaxOutputReportLength(); inLen = d.GetMaxInputReportLength();
            }
            try { Name = d.GetProductName().Trim(); } catch { }
            if (string.IsNullOrEmpty(Name)) Name = "NZXT fan hub";
            Write(new byte[] { 0x60, 0x02, 0x01, 0xe8, 0x01, 0x01, 0xe8, 0x01 });
            Write(new byte[] { 0x60, 0x03 });
            Write(new byte[] { 0x20, 0x03 });
            down = false;
            log("nzxt hub: " + Name + " (" + d.ProductID.ToString("x4") + ")");
            return true;
        }
        return false;
    }

    void ReadLoop(Action<string> log)
    {
        var buf = new byte[inLen];
        while (true)
        {
            int n;
            try { n = stream.Read(buf, 0, buf.Length); }
            catch (TimeoutException) { continue; }
            catch (Exception ex)
            {
                log("nzxt hub: stopped reading: " + ex.Message + "; trying to open it again every 5 s");
                down = true;
                Array.Clear(Mode, 0, 3); // its fans leave the list until it reports again
                while (down)
                {
                    Thread.Sleep(5000);
                    try { Connect(delegate (string m) { if (!down) log(m); }); } catch (Exception) { }
                }
                buf = new byte[inLen];
                continue;
            }
            if (n >= 0x21 && buf[0] == 0x21 && buf[1] == 0x03) { ReadAccessories(buf, log); continue; }
            if (n < 57 || buf[0] != 0x67 || buf[1] != 0x02) continue;
            for (int i = 0; i < 3; i++)
            {
                Mode[i] = buf[16 + i] <= 2 ? buf[16 + i] : 0;
                Rpm[i] = buf[24 + 2 * i] | (buf[25 + 2 * i] << 8);
                Duty[i] = buf[40 + i];
            }
        }
    }

    // LEDs per Hue 2 accessory id; unknown ids count 0 (shortcut: the table covers NZXT's 2019-2024 accessories, add new ids when one shows 0)
    public static int AccessoryLeds(int id)
    {
        switch (id)
        {
            case 0x01: case 0x04: case 0x0A: return 10;       // Hue 1 strip, Hue 2 strip, Underglow 200
            case 0x02: case 0x05: case 0x0B: case 0x0C: case 0x10: case 0x17: case 0x18: case 0x19: return 8; // Aer, strip 8, Aer RGB 2, X3 ring, F RGB Core
            case 0x06: return 6;
            case 0x08: return 14;                             // cable comb
            case 0x09: return 15;                             // Underglow 300
            case 0x11: return 1;                              // Kraken X3 logo
            case 0x13: case 0x14: return 18;                  // F120 / F140 RGB
            case 0x15: case 0x16: return 20;                  // F RGB Duo
            case 0x1C: return 16;                             // F280 RGB Core case
            case 0x1D: case 0x1E: case 0x1F: case 0x2A: return 24;
            default: return 0;
        }
    }

    public static int[] ParseAccessories(byte[] buf)
    {
        var leds = new int[3];
        for (int ch = 0; ch < 3; ch++)
            for (int slot = 0; slot < 6; slot++)
                leds[ch] += AccessoryLeds(buf[0x0F + 6 * ch + slot]);
        return leds;
    }

    void ReadAccessories(byte[] buf, Action<string> log)
    {
        var leds = ParseAccessories(buf);
        Array.Copy(leds, RgbLeds, 3);
        log("nzxt hub: lighting channels " + string.Join(", ", leds.Select(x => x + " LEDs").ToArray()));
    }

    // rgb: flat r,g,b list for every LED on the channel, sent as GRB in 20-LED groups, then applied
    public void Paint(int ch, System.Collections.IEnumerable rgb)
    {
        if (ch < 0 || ch > 2 || down) return;
        var v = new List<byte>();
        foreach (var o in rgb) v.Add((byte)Math.Max(0, Math.Min(255, Convert.ToInt32(o))));
        int count = Math.Min(40, v.Count / 3);
        var grb = new byte[120];
        for (int i = 0; i < count; i++) { grb[3 * i] = v[3 * i + 1]; grb[3 * i + 1] = v[3 * i]; grb[3 * i + 2] = v[3 * i + 2]; }
        for (int g = 0; g < 2; g++)
        {
            var msg = new byte[64];
            msg[0] = 0x22; msg[1] = (byte)(0x10 | g); msg[2] = (byte)(1 << ch);
            Array.Copy(grb, 60 * g, msg, 4, 60);
            Write(msg);
        }
        Write(new byte[] { 0x22, 0xA0, (byte)(1 << ch), 0x00, 0x01, 0x00, 0x00, 0x28, 0x00, 0x00, 0x80, 0x00, 0x32, 0x00, 0x00, 0x01 });
    }

    public static bool Has(string id)
    {
        int ch;
        return id != null && id.StartsWith(Prefix) && int.TryParse(id.Substring(Prefix.Length), out ch) && ch >= 1 && ch <= 3;
    }

    public void Set(string id, int duty)
    {
        int ch = int.Parse(id.Substring(Prefix.Length)) - 1;
        var msg = new byte[] { 0x62, 0x01, (byte)(1 << ch), 0, 0, 0 };
        msg[3 + ch] = (byte)Math.Max(0, Math.Min(100, duty));
        Write(msg);
    }

    void Write(byte[] data)
    {
        var b = new byte[outLen];
        Array.Copy(data, b, data.Length);
        lock (this) stream.Write(b);
    }
}

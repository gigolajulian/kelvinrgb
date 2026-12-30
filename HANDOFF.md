# KelvinRGB handoff

Updated 2026-12-12 by the smart-fan sub session. Repo: github.com/gigolajulian/kelvinrgb (public). Default branch `main`.
README.md has build, release and signing steps. BASELINE.md has the production checks (bedrock). DESIGN.md is the locked look.

## Threads
- One home thread keeps the app's context. Each new request goes to its own sub session that reports back to it.
- One writer per folder at a time. Work in a worktree from `origin/main`; the main checkout was pulled to `main` on 2026-12-12.

## Release
- Latest: **v1.2.21** (2026-12-12, electron 45.6.2), installed on this PC. Every release since 1.2.x is signed (Windows Hello key, ed25519 recovery key); the app installs only signed updates (#28, #50, #59).
- Ship: PR, merge, `npm run dist`, `gh release create vX.Y.Z` with the exe and blockmap (`GH_TOKEN=$KELVINRGB_GH_TOKEN`), then `npm run sign -- --upload` (Windows Hello prompt).
- Install on this PC without the UI: `KelvinRGB.exe --quit`, wait for it to exit, then `setup.exe /S` (exit 2 means the app was still running). Start it with `schtasks /run /tn KelvinRGB` (runs elevated).
- Log: `%APPDATA%\KelvinRGB\log.txt`, reset on every launch. Settings: `%APPDATA%\KelvinRGB\settings.json`.

## Fans (as of 2026-12-12)
- **Smart mode** (#68, #69, `lib/smart.js`): each fan follows the part it cools. Temperatures are smoothed (EMA 8 s), there is 3 °C of hysteresis before a fan slows, and duty moves at most 4%/s up and 1.5%/s down. The 25% floor stays.
  - CPU fans: CPU Tctl, [[60,25],[70,40],[80,60],[88,85],[92,100]]. This CPU idles at 74-77 °C on the Wraith, so the curve starts late.
  - Case fans: the higher of a CPU curve and a GPU hotspot curve.
  - Chipset fan: the board's SuperIO "Chipset" sensor, [[72,25],[78,40],[84,60],[90,100]]. Measured under load: 100% (4,600 rpm) 70 °C, BIOS 61% 72.5 °C, 40% 73.5 °C, 25% (1,760 rpm) 77 °C and flat, no stall. Boards without the sensor leave it on the BIOS.
  - CPU sensor lost: CPU fans go to 100%. Case fans follow the GPU, and go to 100% when both are lost. The chipset fan goes back to the BIOS.
- **Fan safety** (2026-12-30, branch `fix/fan-safety`, README "Fan safety"): overheat ceiling (`HOT` in `lib/smart.js`), stuck-read check in `sidecar/pump.cs`, `sidecar.exe --rescue`, detached sidecar. Tested with fakes only, not yet on real fans.
- **Drift fix** (#70): LibreHardwareMonitor skips a write when the duty is unchanged, so a fan the BIOS or another tool changed stayed wrong. The sidecar now rewrites when the header reads more than 3 points off and logs `reasserting`. Unit-tested only.
- This PC: all 10 controls on Smart. Case fans are on the NZXT hub (`/nzxt/fan/1-3`); board Chassis 1-3, CPU Optional and AIO Pump headers are empty. Last read: CPU fan 59%, chipset fan 31% (2,133 rpm).
- Control ids: NCT6798D `/lpc/nct6798d/0/control/N`: 0-3 Chassis #1-3 (2 and 3 empty), 1 CPU Fan, 4 Chipset Fan, 5 AIO Pump, 6 CPU Optional Fan.
- Another fan app (Armoury Crate, Fan Control...) running: KelvinRGB lets go of those headers (#32). Apex guard: fans go back to the BIOS while the game runs.

## Testing gotchas
- `sidecar.exe --rescue` writes to real fans too: with the app running it sets every fan it drives to 100%.
- **Never run a second `sidecar.exe` while the app runs.** It reads the app's marker (`%LOCALAPPDATA%\KelvinRGB\fans-in-software-mode.txt`) as unclean and sets every listed fan to 100%. For reads, load `sidecar\lib\LibreHardwareMonitorLib.dll` in elevated PowerShell with no set calls.
- From a Claude session, even an elevated `Start-Process -Verb RunAs` sees the Claude app's private copy of `%APPDATA%`. Edit the real settings through a WMI-started process (`Invoke-CimMethod Win32_Process Create`), with the app quit or restarted after.
- Until the next reboot, the chipset fan's BIOS fallback is a fixed 60%. A killed test sidecar left that header in manual mode.

## Lighting and app (since 2026-11-21)
- Home page with quick lighting, fan presets, drivers and system (#21). Drivers page with status colours (#19).
- Effects: Colour cycle, Sweep, Temperature, Wave; effects stay in sync across devices; Case view places every LED in the case (#27, #30, #37, #43).
- Saved themes, live LED strips (#34). Quit leaves the lights on the chosen colour (#29). NZXT hub lights are painted by the sidecar; SteelSeries is left to GG (#64).
- First run names the apps holding devices; "Continue anyway" choices are remembered (#31, #62). Feature cards in First run and Settings (#66). Empty fan headers are hidden (#67).
- Copy screenshot button and Ctrl+Shift+S (#45). Apex guard uses a resident process lister (#51).

## Open
- No open PRs. Dependabot #63 (cross-spawn 7.1.2) and #65 (electron 45.6.2) merged 2026-12-12. Dependabot alerts patched in #72 (npm overrides: tar 8, minimatch 11). One left: glob 7 under @electron/asar 3, fixed only in electron-builder 27 (alpha).
- The CPU runs 74-77 °C at light load: cleaning the Wraith cooler and replacing the thermal paste would cut fan noise more than any curve.
- Drift fix not seen on real hardware yet.
- Main checkout untracked: `mock/deskbox/`, `scripts/rgb-off.py` (Julian decides). Worktree `.claude/worktrees/home` on `home/quick` is merged and 148 behind. Many merged local branches remain.
- Unsigned code (no Authenticode certificate); releases are signed for the updater only.
- BIOS Q-Fan curves (set by Julian, CPU-temp sourced) are the fallback whenever KelvinRGB lets go.

## Decisions
- Apex / EAC: KelvinRGB stops the OpenRGB server and hands fans back to the BIOS while they run.
- GPU fans stay read-only (driver's job).
- Design locked in DESIGN.md (glass, Plex, accent `#8fd3e0`).

## Stale copy
`Projects\RGB` is the first copy before the rename. Not deleted. Julian decides.

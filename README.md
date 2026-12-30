# KelvinRGB

Made by Julian Gigola. Powered by [OpenRGB](https://openrgb.org).

[![Latest release](https://img.shields.io/github/v/release/gigolajulian/kelvinrgb?label=download&color=8fd3e0)](https://github.com/gigolajulian/kelvinrgb/releases/latest)

**[Download the latest KelvinRGB for Windows](https://github.com/gigolajulian/kelvinrgb/releases/latest)**: run `KelvinRGB.Setup.<version>.exe`. Free. Updates install from inside the app.

One dark window for the PC: lighting on every component, fan curves, live sensors and per-device color tuning. It replaces the SignalRGB interface using free engines:

- **Lighting:** [OpenRGB](https://openrgb.org) as an SDK server on port 6742, driven by the `openrgb-sdk` npm package.
- **Sensors and fans:** [LibreHardwareMonitorLib](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) 0.9.6 (MPL 2.0) inside a small sidecar (`sidecar/sidecar.exe`) that talks JSON over stdio.
- **Color tuning:** done in this app. Each device gets red, green and blue gain and a gamma, applied before colors go to OpenRGB, saved per device.

## Install

Download the installer from [the latest release](https://github.com/gigolajulian/kelvinrgb/releases/latest) and run it. It includes the PawnIO driver, and the first-run Setup sheet helps install OpenRGB.

Or build the installer yourself:
```bash
npm run dist
```
This builds the sidecar, then writes `dist\KelvinRGB Setup <version>.exe`. The installer puts the app in `C:\Program Files\KelvinRGB` and adds Start menu and desktop shortcuts. The app always starts as admin (UAC prompt). OpenRGB and PawnIO still need installing once (step 1 below).

The build is unsigned, so Windows SmartScreen may warn the first time: More info, then Run anyway. It uses the default Electron icon for now.

## Release an update

1. Bump `version` in `package.json`, then `npm run dist`.
2. `node scripts/gh.js release create v<version> "dist/KelvinRGB Setup <version>.exe" --title "KelvinRGB <version>"`. `scripts/gh.js` runs gh with the release token (`KELVINRGB_GH_TOKEN`, see Secrets); without it, gh's own login, with a warning. Use it for `pr create` too.
3. `npm run sign -- --upload` shows the Windows Hello prompt (fingerprint or PIN), signs the installer and uploads `KelvinRGB.Setup.<version>.exe.sig` to that release. Installed copies refuse an update without a valid `.sig`.

Installed copies trust two keys (`lib/update.js` `HELLO` and `RECOVERY`):
- **Hello key** (everyday): RSA-2048, named `jg-release-updates`, made by Windows Hello in this PC's TPM. It can't be copied off the PC and isn't synced. `scripts/hello-sign.ps1` signs with it. The Hello prompt doesn't say what is being signed, so approve it only while running your own release. Made once with `powershell -File scripts/hello-sign.ps1 create`, which prints the public key for `HELLO`.
- **Recovery key**: the passphrase-protected ed25519 key `~/.release-keys/updates-ed25519.enc.pem` (or the file `RELEASE_SIGNING_KEY` points to). `node scripts/sign-release.js --recovery --upload` uses it and asks for the passphrase. Run node directly here: under `npm run` the passphrase prompt gets garbled on Windows and always says "wrong passphrase". A key without a passphrase is refused.

The Hello key is lost with a Windows reinstall, a TPM clear, a Hello PIN reset, and maybe a BIOS update (AMD fTPM). Then: make a new Hello key, put its public key in `HELLO`, and sign that release with `--recovery`.

The first release that trusts the Hello key (the transition release) must be signed with `--recovery`, because older installs only trust the ed25519 key. Copies that skip it need a manual download.

## Secrets

The app itself stores no secrets: no accounts, tokens or keys on the user's PC. Four secrets exist on the release side.

| Secret | Unlocks | Where | Rotate |
|---|---|---|---|
| Release signing key, Hello (RSA-2048, everyday) | Installed copies accept an update signed with it | Windows Hello key `jg-release-updates` in the TPM of Julian's PC. Can't be exported, so there is no copy or backup; the recovery key covers its loss. | Make a new one (`scripts/hello-sign.ps1 create`), put its public key in `lib/update.js` `HELLO`, sign that release with `--recovery`. |
| Release signing key, recovery (ed25519) | Same as the Hello key: installed copies accept an update signed with either | `~/.release-keys/updates-ed25519.enc.pem` on Julian's PC (passphrase in Apple Passwords), backup `D:\Dropbox\KEYS\kelvinrgb-updates-ed25519.enc.pem` with the public key. No plain copy. | Make a new key pair, put the public half in `lib/update.js` `RECOVERY`, ship one release signed with the old key. Copies that skip that release can't update and need a manual download. |
| Release token `KELVINRGB_GH_TOKEN` (fine-grained) | Releases and pull requests on gigolajulian/kelvinrgb only. Resource owner gigolajulian, repository access only gigolajulian/kelvinrgb; Contents read and write (covers releases), Pull requests read and write, Metadata read (automatic); expires 2027-02-23 (90 days) | User environment variable on Julian's PC; `scripts/gh.js` passes it to gh as `GH_TOKEN` for release calls only | Before it expires: a new token with the same settings at github.com/settings/personal-access-tokens/new, replace the variable, revoke the old one. A stolen token can upload an installer but can't sign it. |
| GitHub login (gh CLI, 2FA) | Push and create releases on every repository of the account, edit workflows, gists (scopes repo, workflow, read:org, gist; no expiry) | gh's credential store on Julian's PC | `gh auth refresh` or revoke the OAuth app at github.com/settings/applications. Release calls no longer need it once `KELVINRGB_GH_TOKEN` is set. |

## Checks

`npm test` runs the unit tests, including the sidecar's safety loop (compiled with Windows' csc, so that test needs Windows).
These scripts check the rest: `secret-scan.js` (leaked keys), `lock-check.js` (lockfile drift), `uninstall-check.js`
(uninstall leftovers), `crypto-check.js` (no homemade crypto) and `licence-check.js` (bundled licences ship), all in
`scripts/`. CI runs everything except the uninstall check on every PR. BASELINE.md lists every production-readiness check,
its proof and what's still open.

## Setup (run from source)

1. Install the engines (once):
   ```bash
   winget install --id OpenRGB.OpenRGB --exact
   ```
   ```bash
   winget install --id namazso.PawnIO --exact
   ```
   PawnIO is the signed driver LibreHardwareMonitor 0.9.6 uses to read the Super I/O chip (fans, board temps).
2. Install and build:
   ```bash
   npm ci
   ```
   ```bash
   npm run build:sidecar
   ```
   The sidecar builds with the C# compiler that ships with Windows. No .NET SDK needed. `sidecar/fetch-deps.mjs` pulls LibreHardwareMonitorLib and its dependencies from nuget.org into `sidecar/lib`.
3. Quit SignalRGB first, including its tray icon and `SignalRgbService`. Both apps fight over the same devices.
4. Start:
   ```bash
   npm start
   ```
   The app asks for admin once per launch (UAC). LibreHardwareMonitor needs admin for fan headers and CPU temps. OpenRGB needs it for RAM and motherboard lighting over SMBus. If OpenRGB is not already running, the app starts it with `--server --startminimized`.

To run OpenRGB yourself instead: open it, go to the **SDK Server** tab and click **Start Server** (port 6742).

## Fan safety

- Every fan starts on **BIOS** (motherboard control). Nothing changes until you pick Curve or Fixed and click Apply.
- Duty never goes below **25%**. The sidecar clamps it too, so a bug in the app cannot stop a fan.
- The app sends a heartbeat every second. If the app closes, crashes or hangs for 5 s, the sidecar hands every fan back to the BIOS. It runs detached, because Windows would otherwise kill it together with a crashed app.
- **Too hot:** CPU at 90 °C or GPU hotspot at 100 °C for 3 s puts every fan on Smart, Curve or Fixed at 100%, until they fall under 83 °C and 90 °C. A smart chipset fan keeps to its own sensor.
- **Lost sensor:** a reading of 0, 120 °C or more, or none counts as lost. Without a CPU temperature every fan KelvinRGB drives runs at 100%, except a smart chipset fan, which keeps to its own sensor. With only the GPU's lost, a smart case fan follows the CPU.
- **Stuck hardware read:** after 10 s the sidecar kills itself (the app does it after 15 s without readings) and a fresh one, `sidecar.exe --rescue`, puts the fans it held at 100%.
- **Sleep:** the fans go to the BIOS before the PC sleeps, and the sidecar starts again when it wakes.
- If the sidecar itself crashes, it restores the BIOS on the way out. The app restarts it.
- If the sidecar is **force-killed** (Task Manager, `taskkill /F`), nothing can run in it. The app starts the rescue, then a new sidecar. Both find the leftover marker (`%LOCALAPPDATA%\KelvinRGB\fans-in-software-mode.txt`) and hold those fans at **100%** until reboot. The BIOS's own settings went with the killed process, so full speed is the only safe value. A reboot clears it.
- GPU fans stay with the AMD driver. They are read-only here.

## Apex Legends / Easy Anti-Cheat

**Risk:** OpenRGB and LibreHardwareMonitor both load low-level drivers (PawnIO, plus SMBus access). Easy Anti-Cheat can flag or block drivers like these. I have not tested this with EAC. If that worries you, uninstall PawnIO or don't run the app while playing.

What the app does: every 4 s it checks for `r5apex.exe`, `r5apex_dx12.exe` and `EasyAntiCheat*.exe`. While any of them runs, it hands the fans back to the BIOS, stops the sidecar, stops sending lighting and disconnects from OpenRGB. It resumes once the game closes. The PawnIO driver service stays installed while the game runs. OpenRGB stays open unless you quit it.

## Layout

- `main.js`: window, OpenRGB client, lighting loop, sidecar manager, fan curves, Apex guard.
- `lib/math.js`: color tuning, effects, curve math (tested in `test/`, run `npm test`).
- `renderer/`: the UI (Lighting, Drivers, Cooling, Monitoring).
- `sidecar/`: LibreHardwareMonitor bridge (`sidecar.cs`, `build.ps1`, `fetch-deps.mjs`).

Settings live in `%APPDATA%\kelvinrgb\settings.json`.

## Credits

- **[OpenRGB](https://gitlab.com/CalcProgrammer1/OpenRGB)** (GPL 2.0) by Adam Honse and contributors. KelvinRGB is powered by OpenRGB: every lighting change goes through its SDK server. OpenRGB is installed separately and is not bundled.
- **[openrgb-sdk](https://www.npmjs.com/package/openrgb-sdk)** (MIT) for the Node client.
- **[LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)** (MPL 2.0) for sensors and fan control.
- **[PawnIO](https://pawnio.eu)** for the hardware access driver.
- **[HidSharp](https://software.seekye.com/hidsharp)** (Apache 2.0), **BlackSharp**, **DiskInfoToolkit** and **RAMSPDToolkit** (MPL 2.0) ship with LibreHardwareMonitor; licences and sources in `resources\sidecar\lib\SIDECAR-NOTICE.txt`.
- **[bufferpack](https://github.com/ryanrolds/bufferpack)** (BSD 3-Clause, Fair Oaks Labs) for openrgb-sdk's packet format.
- **[IBM Plex](https://github.com/IBM/plex)** (SIL OFL 1.1) for the fonts.

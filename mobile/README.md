# Rayomand Mobile (Kotlin Multiplatform + Compose)

Native Android and iOS app for the CMS: sign-in, notification feed, content
list, and comment moderation — the daily-use screens, not the full admin.

The app talks to the `/api/mobile/*` endpoints (bearer token, no cookies),
which are implemented and tested in the CMS. Shared networking, models, and
screen state live in `:shared`; the Compose UI in `:composeApp` runs on both
platforms.

It also ships an **automatic server installer**: from the sign-in screen,
"Install the CMS on your server" takes only the server **IP address** and the
**SSH password**, runs the whole install itself over SSH (clone the official
repo → install PostgreSQL and Redis → build and start the CMS), shows a live
progress screen, and finishes by showing the public login URL. The password is
used only to open the SSH session and is never stored in the app.

> The app runs the install over SSH as `root`. Some hardened servers disable
> `PermitRootLogin`; temporarily allow it (or use a key) when using this
> installer, then re-lock the server afterwards.

The repository URL lives in
[`ProjectInfo.kt`](shared/src/commonMain/kotlin/com/rayomand/mobile/shared/ProjectInfo.kt).

Prebuilt Android APKs are published on the repository's **Releases** page when a
build is produced; the automatic installer described here is in source
(`1.3.0`), so build the app from this tree if no matching artifact is available.

---

## Automatic installer (in-app, version 1.3.0)

From the sign-in screen, **Install the CMS on your server** asks for exactly
two things:

1. **Server IP address** (or hostname)
2. **SSH password**

Then a single **Install now** button does the rest. No SSH user, directory or
port — the app uses `root@<ip>:22` and `/opt/rayomand:3131`.

### What the app does

`RemoteInstaller` builds one self-contained shell script with
`ProjectInfo.installScript(host, webPort)` and executes it over SSH through
`SshExecutor` (JSch on Android/JVM). While it runs the screen streams progress
lines; when it finishes it shows the public login URL. The script:

1. Clones the official repository into `/opt/rayomand`
   (`git clone --`; an existing checkout gets `git pull --ff-only`; a non-git
   directory is refused, never overwritten).
2. Installs **PostgreSQL** with `scripts/provision-postgres.sh` — writes one
   `DATABASE_URL` into the private `.env`, creates the `rayomand` role and
   database, and re-authenticates before running the installer.
3. Installs **Redis** from the distro package (apt/dnf/yum/apk), starts it via
   the service manager or a daemonised process, and writes
   `REDIS_URL=redis://127.0.0.1:6379`.
4. Writes `PUBLIC_ORIGIN=http://<your-host>:<web-port>` so the same-origin
   setup guard and the login link use the owner's real address.
5. Runs `install.sh --yes` (dependencies, production build, systemd unit) and
   prints the login URL.

**Secrets never travel through the phone.** `SETUP_TOKEN`,
`MAIL_SESSION_SECRET` and the database password are generated on the server.

**The password is not stored.** It exists only as a local parameter for the
duration of the SSH session; the UI also discards the field value when the run
ends. Nothing is written to disk.

### Requirements on the server

- A Linux server (Debian/Ubuntu, RHEL/CentOS/rocky, or Alpine) with Node 24.15+
  or permission for the installer to install it.
- ` PermitRootLogin yes` (or password auth for the account you use) for the SSH
  connection; installers run privileged steps with `sudo`.
- Port 22 reachable from the phone, and the web port (3131 by default) open.

### Where the logic lives

| File | Role |
|------|------|
| `shared/.../ssh/SshExecutor.kt` | interface + `expect`; runs a script on a host and streams lines |
| `.../ssh/SshExecutor.android.kt` | JSch implementation for Android |
| `.../ssh/SshExecutor.jvm.kt` | same implementation for the JVM (shared unit tests) |
| `.../ssh/RemoteInstaller.kt` | drives the run, tracks status, extracts the login URL |
| `.../ProjectInfo.kt` | `installScript` (the remote payload) + `extractLoginUrl` |
| `composeApp/.../InstallScreen.kt` | the two-field UI, progress and done screen |

---

## Layout

```
mobile/
  shared/          KMP module: Ktor client, DTOs, SessionStore, AppViewModel
    commonMain/    code shared by Android + iOS
    androidMain/   OkHttp engine, SharedPreferences settings
    iosMain/       Darwin engine, NSUserDefaults settings
  composeApp/      Compose Multiplatform UI (Android + iOS)
    commonMain/    App.kt (sign-in, home, tabs)
    androidMain/   MainActivity, Application
    iosMain/       MainViewController() for SwiftUI
```

## Build requirements

- **JDK 17** (the build fails with a clear "JAVA_HOME is not set" error if
  missing). Android Studio bundles one; or install Temurin 17.
- Android SDK with platform 35 (already required by `compileSdk`).
- For iOS: Xcode 15+ and macOS.

Shared unit tests (from the repository root):

```bash
npm run test:mobile:shared
```

This runs `:shared:jvmTest` against the common installer and API code, so the
shared logic can be verified with JDK 17 without installing the Android SDK.
Building the Android app itself still requires the SDK.

## Android

```bash
cd mobile
./gradlew :composeApp:assembleDebug
# APK: composeApp/build/outputs/apk/debug/composeApp-debug.apk
```

Install on a running emulator:

```bash
adb install -r composeApp/build/outputs/apk/debug/composeApp-debug.apk
```

The emulator reaches the host's CMS at `http://10.0.2.2:3131` (the default
server address in the sign-in screen). On a physical device, open the sign-in
screen and replace the address with your server's LAN IP or domain.

## iOS

Open `mobile/` in Android Studio? No — open it with the Kotlin Multiplatform
plugin, or generate an Xcode project:

```bash
cd mobile
./gradlew :composeApp:linkDebugFrameworkIosSimulatorArm64
```

Then create an Xcode app that calls `MainViewController()` from `ComposeApp`
and sets it as the root. A full Xcode project file is intentionally not
committed; the framework is the stable boundary.

---

## Sign-in and the device id

1. Enter server address, username, password.
2. The app POSTs `/api/mobile/auth`; the CMS returns a bearer token (90 days by
   default) and registers the device.
3. The token and a generated device id are stored with `multiplatform-settings`.
4. Every subsequent call sends `Authorization: Bearer <token>`.

To cut off a lost phone: **Studio → Mobile** lists devices and tokens and can
revoke the token; the next request from that device gets `401`.

## Polling model

The app polls `/api/mobile/notifications?since=<last_id>` (foreground). The CMS
does not send push — there is no vendor push service in the loop. That keeps the
install self-contained; providers can add FCM/APNs later without changing the
CMS data model.

---

## What is verified

- **The Android APK was built and run on an emulator (Android 36).** Sign-in
  against a running CMS instance succeeded, and all three tabs (Alerts, Content,
  Review) rendered. A real order-status change on the server produced a live
  "Order #… → completed" alert in the app; tapping Read cleared it and the
  unread badge; the device auto-registered in the CMS.
- Every `/api/mobile/*` endpoint was exercised directly as well: login →
  bearer token, bootstrap, notification feed, mark-read, content list,
  moderation list, device registration.
- **iOS** shares the same `:shared` code and `App.kt` UI; the Darwin engine and
  `NSUserDefaults` storage are wired. The iOS framework was not built here
  (no macOS/Xcode), so run `./gradlew :composeApp:linkDebugFrameworkIos…` on a
  Mac to produce it.

### Build note for restricted networks

Google's Maven host (`dl.google.com/dl/android/maven2`) returns 404 through
some corporate proxies. `settings.gradle.kts` lists the Aliyun mirror first for
that reason; remove those lines if your network reaches Google directly.


# Building Sende

On Windows, with:

- Node.js 22 or newer
- JDK 17 and the Android SDK (Android Studio installs both)
- Visual Studio 2022 Build Tools with "Desktop development with C++"

```
cd android
gradlew testDebugUnitTest assembleRelease
copy app\build\outputs\apk\release\app-release.apk ..\windows\companion\Sende.apk

cd ..\windows
npm ci
npm run tools      gets scrcpy and the voice engine (30 MB) and checks them
npm run helpers    builds the camera, touchpad and voice helpers
npm test
npm run dist       the installer is in dist
```

`npm start` opens Sende without installing it. Without `tools`, `helpers` or `Sende.apk`, sending files still works, and the Phone pages need them.

**Your own key.** Without one, the phone app is signed with your computer's debug key. For an app that others can update, make a key and put `storeFile`, `storePassword`, `keyAlias` and `keyPassword` in `android/keystore.properties`. Git ignores that file. Keep a copy of the key somewhere safe.

**Versions.** The same version belongs in `windows/package.json`, `windows/companion/app.json` and `android/app/build.gradle.kts`.

## Trying it without touching your own things

These environment variables keep a test copy away from your phone, keyboard and settings:

| Variable | What it does |
|---|---|
| `SENDE_DATA` | Own folder for settings, scans and photos |
| `SENDE_HANDS` | A script instead of the keyboard and mouse, so nothing is typed |
| `SENDE_HIDE` | No pop-ups |
| `SENDE_ADB_PORT` | Own adb server |
| `SENDE_PHONE`, `SENDE_PORTS` | Where to look for a phone to pair |
| `SENDE_OPEN_PORT`, `SENDE_LINK_PORT` | Instead of 5555 and 28556 |
| `SENDE_WIFI` | The name of the Wi-Fi |
| `SENDE_VOICE`, `SENDE_SAY` | Folder of the voice model; a sound file instead of the microphone |
| `SENDE_TOOLS` | Another `companion` folder |

# How Sende works

| Folder | What it is |
|---|---|
| `windows/src` | The window, and sending files (Electron) |
| `windows/companion` | Everything that works together with an Android phone |
| `android` | The phone app (Kotlin) |
| `site` | The website, one file. GitHub puts it online when it changes |
| `rooms` | Optional server for sending over the internet (Cloudflare Worker) |

## Sending files

One device runs a small web server on the local network. The other side is the app, or any browser. Files travel in pieces and continue after a break. `windows/src/page/guest.html` is the page a browser gets. It is the same file as `android/app/src/main/assets/guest.html`: change both together.

Devices find each other with small messages on the Wi-Fi (`find.js` and `Beacon.kt`, `nearby.js` and `Nearby.kt`). Paired devices recognise each other by a shared key (`handshake.js` and `Handshake.kt`).

## Phone and computer

Android's own encrypted debugging doesn't work while the phone is the hotspot. So the phone app opens a TLS 1.3 port (28556, `SecureLink.kt`) that accepts exactly one computer, and passes it on to the debugging port inside the phone. `companion/lib/tunnel.js` is the computer's end. Both sides compare the other's whole certificate. The phone keeps its key in Android's secure storage; the computer's key is encrypted for the Windows user.

The debugging port on the network (5555) is only used to put the app on the phone, to pair, and to start the app again. It is never used for data.

| Part | File in `windows/companion` |
|---|---|
| Everything the window can ask for, pop-ups, lock | `companion.js` |
| Finding the phone | `lib/phone.js` |
| Talking to the phone app, installing it | `lib/link.js` |
| Encrypted link and keys | `lib/tunnel.js`, `lib/cert.js` |
| Fingerprint first, laptop guard, history, checks | `lib/guard.js`, `lib/history.js`, `lib/checks.js` |
| Voice, own words, commands, reminders | `voice/`, `lib/voice.js`, `lib/words.js`, `lib/commands.js`, `lib/remind.js` |
| Page "My laptop", buttons, rules | `lib/desk.js`, `lib/buttons.js`, `lib/rules.js` |
| Mouse, keys and touchpad | `lib/hands.js`, `camera/pcinput.cpp`, `camera/touchpad.cpp` |
| Screen, apps, recording, clipboard | `lib/scrcpy.js` |
| Webcam | `lib/camera.js`, `camera/feeder.cpp`, `camera/softcam` |
| Phone files and photo backup | `lib/files.js` |

## The look

Colours, letters and corners come from the Stavholt design system and are named by role, not by colour: `windows/src/ui/theme.css` and `android/app/src/main/res/values/colors.xml`. Manrope covers Latin letters. Urdu, Arabic and Hindi use the device's own font.

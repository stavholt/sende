<p align="center"><img src="windows/build/icon.png" width="88" alt=""></p>
<h1 align="center">Sende</h1>
<p align="center">Your phone and your computer, working together over your own Wi-Fi.<br>Free and open source. Powered by <a href="https://stavholt.com">Stavholt.com</a>.</p>
<p align="center"><a href="https://github.com/stavholt/sende/releases/latest"><b>Download for Windows</b></a> &nbsp; <a href="https://github.com/stavholt/sende/releases/latest/download/Sende.apk"><b>Download for Android</b></a> &nbsp; <a href="https://stavholt.github.io/sende/"><b>See every feature in action</b></a></p>

![Sende on Windows, with sample data](docs/screens/windows-light.png)

*Sende* is Norwegian for "to send". It began as a quick way to move files between a phone and a laptop. Now it also brings the phone's screen, camera, calls and messages to the computer. There is no account, no ads and no tracking.

<p align="center"><img src="docs/screens/phone-light.png" width="250" alt="Sende on Android, light"> <img src="docs/screens/phone-dark.png" width="250" alt="Sende on Android, dark"></p>

## What it does

**Send files.** Photos, videos, folders, text and links, both ways, between Android, iPhone and Windows. iPhones need no app: they scan a code and use the browser. Two phones can send to each other without any internet.

**Use your phone on your computer** (Android and Windows)

| | |
|---|---|
| Phone | See and control the screen, open single apps in their own windows, take screenshots, record |
| Webcam and mic | The phone's camera as "Sende Camera" in Zoom, Teams, Meet and browsers |
| Messages and calls | Read and send SMS, answer notifications, take, reject and dial calls |
| Files | Browse the phone's files, back up new photos by themselves |
| Voice | Hold a button on the phone and speak; the text appears on the computer. English, worked out on your own computer |
| Touchpad | The phone as touchpad, pointer, slide remote and shortcut buttons |
| Security | Encrypted link, fingerprint approval, trusted places, access history and an emergency stop |

## Install

You need Windows 10 or 11 (64-bit), and Android 10 or newer for the phone app.

1. Get the latest **Sende-Setup.exe** from [Releases](https://github.com/stavholt/sende/releases/latest) and run it. The installer isn't signed yet, so Windows may say "Windows protected your PC". Click **More info**, then **Run anyway**.
2. If the firewall asks, allow Sende on private networks.

**Only want to send files?** Put both devices on the same Wi-Fi. On an iPhone, click **Show QR code** on the computer and scan it. On Android, download [**Sende.apk**](https://github.com/stavholt/sende/releases/latest/download/Sende.apk) on the phone, open it, and tap **Connect a computer**.

**Want everything?** Do this once for each Android phone:

1. Join the computer to the phone's hotspot. The same Wi-Fi works too.
2. On the phone, open Settings, search for **Build number** and tap it seven times. Then search for **Wireless debugging** and turn it on.
3. In Sende on the computer, open **Phone**, click **Set up** and type the code from **Pair device with pairing code**. On the same Wi-Fi, also type the address shown above the code.
4. Click **Install**. Sende puts its app on the phone.

After that it connects by itself. When the phone restarts, turn on Wireless debugging again for screen, files and webcam.

## Is it safe?

The phone app asks for a lot: messages, calls, camera, microphone and notifications. It needs them to show those things on your computer, and it sends them nowhere else. [docs/PRIVACY.md](docs/PRIVACY.md) lists each permission and what it is for.

- The phone accepts one paired computer. The link uses TLS 1.3, and both sides check the other's key.
- Sharing files with a browser, such as from an iPhone, uses plain http inside your own Wi-Fi, protected by a PIN. Use it on networks you trust.
- Turn off **Wireless debugging** when you stop using Sende. Then nothing can use it.

Found a weakness? Please read [SECURITY.md](SECURITY.md) first.

## Good to know

- Only use it with your own phone, or with the clear permission of the person who owns it.
- Voice typing needs one 1.4 GB download, started by you. A graphics card makes it fast.
- "Phone as mic" needs the free [VB-CABLE](https://vb-audio.com/Cable/), which you install yourself.
- **Over the internet** stays hidden until you run your own small server. See [rooms](rooms/README.md).
- The phone app speaks English, Urdu, Hindi, Arabic and Indonesian. The pages for the computer are in English.

## Build it yourself

[docs/BUILD.md](docs/BUILD.md) has the steps, and [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) explains the parts. Help is welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE). Sende stands on the work of others, above all [scrcpy](https://github.com/Genymobile/scrcpy): see [THIRD-PARTY.md](THIRD-PARTY.md). The names Stavholt and Sende and the Sende icon are not part of the licence, so give your own version its own name and icon.

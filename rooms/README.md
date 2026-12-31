# Sende Rooms

The server behind "Over the internet": two devices, one 5-letter code. It only passes messages on. They are locked with a key that only the two devices have. Nothing is stored.

It is optional. Sende hides "Over the internet" until you run this server yourself.

| Part | File |
|---|---|
| Server (Cloudflare Worker and Durable Object) | `src/index.js` |
| Page for iPhones and browsers | `public/index.html`, `app.js`, `words.js` |
| The browser's side of a room (Android: `RoomLink.kt`; change both together) | `public/link.js` |

## Cost (Cloudflare, checked 30 December 2026)

- **Free plan: 0.** When a daily limit is reached, rooms stop working until midnight UTC. Nothing is charged.
- Daily limits: 100,000 requests and 13,000 GB-seconds. That is about 28 hours of rooms a day, or about 160 GB, whichever comes first.
- **Paid plan:** from 5 US dollars a month, only if you choose it.
- Limits built in here: 2 devices, 1 hour and 2 GB for each room; 30 tries a minute for each address.

## Trying it here

`npm install`, `npm test`, or `npm run dev` and open http://localhost:8787.

## Putting it online

1. `npx wrangler login` (your own Cloudflare account), then `npm run deploy`. It prints an https address.
2. Put `url=https://that-address` in `rooms.properties` in the `android` folder, and `"rooms": "https://that-address"` in `windows/src/config.json`. Build both again. "Over the internet" then shows up, and the privacy policy includes the part about it.

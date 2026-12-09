# Connect: ephemeral cross-device clipboard & file bridge

Open the site on your PC and phone, pair them with a QR code, and move text, links, code, screenshots, files and whole folders in **both directions**. Data goes **browser to browser over encrypted WebRTC**. There's no backend, no database, no accounts and no cloud copy. **End & Wipe** erases everything on every connected device.

- Spec: [BLUEPRINT.md](BLUEPRINT.md) · Engineering contract: [CLAUDE.md](CLAUDE.md) · UI standards: [.claude/skills/frontend-craft/SKILL.md](.claude/skills/frontend-craft/SKILL.md)

## Run locally

```bash
npm install
npm run dev          # http://localhost:5173 (localhost is a secure context)
```

### Test Windows ↔ Android on the same Wi-Fi

WebCrypto, the camera (QR scanning) and clipboard APIs need **HTTPS**, so a plain `http://192.168.x.x` URL won't work on the phone.

```bash
npm run dev:lan      # HTTPS with a self-signed cert, listening on your LAN IP
```

1. Open the printed `https://192.168.x.x:5173` URL on the PC, accept the certificate warning, then **Start session**.
2. On Android Chrome open the same URL and accept the warning (*Advanced → Proceed*). Then tap **Scan QR code** and point it at the PC screen, or type the Session ID + passcode.
3. Both badges turn **Live** and the device list shows **Direct · LAN**.

> Two tabs in the **same browser profile** share one identity and count as one device with several tabs. To simulate two devices on one machine, use a private window or a second browser.

## Deploy to Vercel

1. Push this folder to a Git repo and import it in Vercel. It's detected as **Vite**. `vercel.json` already sets the build (`npm run build` → `dist`), the SPA rewrite and the security headers.
   Or, from this folder: `npx vercel` then `npx vercel --prod`. This runs the CLI through npx; no global install is needed.
2. Optional, but recommended for strict mobile or corporate networks: add a TURN relay under **Settings → Environment Variables**, then redeploy:

| Variable | Example (Metered free tier) |
| --- | --- |
| `VITE_TURN_URL` | `turn:global.relay.metered.ca:80,turn:global.relay.metered.ca:443,turns:global.relay.metered.ca:443?transport=tcp` |
| `VITE_TURN_USERNAME` | *(from your Metered dashboard)* |
| `VITE_TURN_CREDENTIAL` | *(from your Metered dashboard)* |
| `VITE_STUN_URL` | *(optional; default is Google + Cloudflare STUN)* |

`VITE_*` values are compiled into the public bundle. Use a free-tier TURN key you're fine exposing. TURN only relays DTLS-encrypted bytes it can't read.

## Scripts

`dev` · `dev:lan` · `build` · `preview` · `preview:lan` · `typecheck` · `lint` · `icons` (regenerates the PWA icons without extra dependencies)

## Security model (short)

- Session ID picks the rendezvous topic (relays see only its hash). The **passcode** is stretched with PBKDF2-SHA256 at 600k iterations into the AES-GCM key that encrypts the WebRTC handshake. A wrong passcode can't connect at all.
- Data channels are DTLS-encrypted end to end. Peer identities are ECDSA keys checked against DTLS fingerprints, and the host's authority is a signed, validated record.
- Join links keep secrets in the `#fragment`, which is never sent to servers. The app scrubs it from the address bar right away.
- The local recovery cache (OPFS, with IndexedDB as fallback) is AES-GCM-encrypted with a passcode-derived key. It's deleted on End & Wipe and purged after 24 h if abandoned.

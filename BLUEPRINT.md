# MASTER PROJECT BLUEPRINT: Ephemeral Cross-Device Web Clipboard & File Bridge

> Canonical product spec. Saved 2026-12-09. Section 4 (stack) is a **candidate** direction, not yet verified.

## 1. Project Vision & Problem Statement

Build a fast, secure, frontend-only web application that acts as a real-time, bi-directional shared clipboard and file-transfer bridge between any devices (primary targets: Windows PC and Android smartphones, plus any modern desktop/mobile browser).

Instead of emailing files to yourself, using WhatsApp "Message Yourself," installing third-party desktop apps, or uploading private data to cloud storage, a user simply opens a URL in any browser, creates or joins a private session, and instantly exchanges text, links, code snippets, screenshots, photos, files, and entire folders across linked devices.

### Core Philosophy

- **Zero Friction:** No accounts, no sign-ups, no app installation required. Just open the website and link devices.
- **Zero Database / Zero Cloud Persistence:** No backend server storing user files or clipboard history. Data lives strictly in active peer devices during the session.
- **Ephemeral by Design:** Everything shared is bound strictly to that active session. The moment the session is ended, all data is permanently wiped from every connected device.
- **Bi-Directional & Interactive:** Any connected device (Android or PC) can push items into the session, and any connected device can view the live shared board and click to copy or save only the exact items they want.

## 2. Core User Journey & Functional Requirements

### A. Session Creation & Joining (Host & Client Model)

1. **Start Session (Host Device):**
   - User opens the web app and starts a new session.
   - System generates (or lets the user customize) session credentials: Session/Room ID + Passcode/PIN.
   - System generates a scannable QR code and a Quick-Join Link with credentials stored strictly inside the URL fragment (`#...`) so secrets never reach hosting servers or network logs.
2. **Join Session (Client Device(s)):**
   - User opens the website on another device (e.g., scans QR code from Android, or types Session ID + Passcode on PC).
   - Devices establish a direct, encrypted peer-to-peer connection.
   - UI displays real-time Connected Devices / Presence Status (e.g., "Windows PC + Android Connected", connection latency/health, and direct vs. relayed status).
3. **Flexible Bi-Directional Sharing:**
   - Not strictly one-way: whether the session starts on PC or Android, both sides can send and receive.
   - Optional toggle for "Host-Only Send (Read-Only Client)" mode to lock down a session.

### B. Supported Content Types & Interactions

Every shared item appears immediately as an interactive card in the shared session feed (with tabs/filters for All / Text / Images / Files & Folders).

1. **Copied Text, URLs & Code Snippets**
   - User pastes text (`Ctrl+V` on PC, or 1-tap "Paste from Clipboard" button on Android/PC) or uses an optional Auto-Sync on Tab Focus toggle.
   - Receiver sees the text card immediately with:
     - 1-click "Copy" button (copies into the receiving device's OS clipboard).
     - Smart detection for URLs (clickable "Open Link" button) and multi-line code/JSON (clean monospace preview).
2. **Images & Screenshots**
   - Supports pasting raw clipboard screenshots (`Ctrl+V` / Paste button) and uploading from Android gallery or PC file explorer.
   - Receiver sees an inline thumbnail/lightbox preview with 1-click "Copy Image" (where the browser supports clipboard image writing) and 1-click "Save/Download".
3. **Single & Multiple Files**
   - Drag-and-drop (PC) and native file picker (Android & PC) for any format (PDF, APK, DOCX, ZIP, MP4, etc.).
   - Shows filename, size, MIME icon, and live transfer progress bars.
   - Receiver clicks to Save/Download the specific file they need.
4. **Folders (Directory Transfers)**
   - Drag a folder onto the page or select one via directory picker (`webkitdirectory`).
   - Preserves folder name and relative directory structure.
   - Receiver sees a Folder Card (folder name, total file count, total size) and can either:
     - Download the entire folder as a `.zip` (bundled client-side), or
     - Expand the folder tree in the UI to download/preview individual files.

### C. Session Persistence, Reconnection & Hard Wipe

- **Accidental Tab Close / Browser Refresh (session still active):**
  - **Client rejoins:** reopening with the same Session ID + Passcode reconnects to live peer(s) and syncs the current feed (text, images, files, folders).
  - **Host refreshes / reopens:** active session data is temporarily cached locally in encrypted browser storage (OPFS / IndexedDB) bound to the session key. Re-entering the same credentials while the session hasn't been ended rehydrates the session and resumes syncing.
- **Explicit "End Session" (Hard Wipe):**
  - Broadcasts a signed termination command to all connected devices.
  - Every device immediately:
    1. Severs all peer connections.
    2. Wipes all in-memory state and revokes all `ObjectURL` blobs.
    3. Purges all temporary local cache (IndexedDB / OPFS / sessionStorage).
  - Logging back in with old credentials afterwards yields a clean, empty state with zero leftover data.

## 3. Non-Negotiable Constraints

1. **100% Frontend-Only & Static Deployment:** deploys cleanly on Vercel (static site / SPA). Zero custom backend servers and zero databases (no Supabase, Firebase DB, Postgres, or S3 buckets).
2. **Fast & Low-Latency:** direct P2P transfer over local Wi-Fi or cellular so files move at maximum LAN/network speed without a cloud middleman.
3. **Privacy & End-to-End Security:**
   - All signaling handshakes and data channels are end-to-end encrypted using the session passcode.
   - No file contents, images, or clipboard text may ever be readable by signaling relays or Vercel logs.
4. **Universal Cross-Device Usability:**
   - Works smoothly on Windows (Chrome, Edge, Brave, Firefox) and Android (Chrome, Brave, Samsung Internet), with graceful degradation on iOS Safari.
   - Installable as a PWA (Android home screen / Windows taskbar).
5. **Free-Tier Sustainable:** all signaling, STUN, and fallback TURN relays must run reliably on generous free tiers or public decentralized infrastructure.

## 4. Candidate Technical Stack & Architecture Direction

*(To be researched, stress-tested, and finalized in the research phase.)*

- **Frontend & UI:** React + TypeScript + Vite + Tailwind CSS + PWA support (`vite-plugin-pwa`).
- **Serverless P2P Networking & State Sync:** Trystero (v0.27+) over WebRTC DataChannels, claimed to provide:
  - Zero-backend room discovery over public relays, AES-256-GCM encrypted SDP signaling, PBKDF2-SHA256 (600,000 iterations) room-password key derivation, and ECDSA P-256 self-certifying identities bound to WebRTC DTLS fingerprints.
  - Built-in `makeState` / `makeUserState` with signed records and Hybrid Logical Clocks for late-joiner and reconnect state sync.
  - Built-in `roles()` plugin for verified Host/Admin controls (session kill-switch, host-only mode).
  - Built-in `makeAction` supporting binary streams, chunking, backpressure, metadata, receive size gates, and upload/download progress callbacks.
- **NAT & Strict Firewall Traversal:** free public STUN (e.g., Cloudflare STUN) plus a free-tier TLS TURN relay (e.g., Metered Open Relay) so Windows on Wi-Fi and Android on 5G / strict corporate networks connect reliably.
- **Ephemeral Client-Side Storage (tab-reopen recovery):**
  - OPFS via Web Workers for streaming large files without mobile RAM crashes, plus IndexedDB for structured session metadata and as a fallback where OPFS is restricted.
  - Encrypted with Web Crypto using keys derived from the session passcode; wiped completely on session end.
- **Client-Side Folder Handling:** recursive `DataTransferItem.webkitGetAsEntry()` (drag-and-drop) + `<input webkitdirectory>` picker, with streaming compression (e.g., `fflate` in a Web Worker) for on-demand `.zip` downloads.
- **Pairing UX:** QR code generator + in-browser camera QR scanner for ~2-second PC ↔ Android linking.

## 5. Known Browser Constraints & Edge Cases to Design Around

1. **Clipboard security sandbox:** pages cannot silently read the OS clipboard while minimized/unfocused. Mitigate with:
   - Global `Ctrl+V` / paste listener anywhere on the page.
   - Prominent 1-tap "Paste & Send" button (critical for Android).
   - Optional "Auto-Read Clipboard on Tab Focus" toggle using `navigator.clipboard.read()`.
2. **Android background tab sleep:** switching away from Chrome suspends tabs and drops WebRTC connections. Needs heartbeat, `visibilitychange` auto-reconnect, and Wake Lock during large transfers.
3. **Memory & large-file limits:** multi-hundred-MB files or big folders can crash mobile tabs if buffered naively. Enforce chunked streaming (e.g., 64 KB chunks, ordered delivery, backpressure), OPFS disk buffering, and immediate `URL.revokeObjectURL()` cleanup.
4. **Same-device multi-tab vs. multi-device identity:** peer identity must be handled so the same session open in multiple tabs/devices never causes duplicate-echo loops.

## 6. UI/UX Design Direction

- **Aesthetic:** clean, modern, dark-mode-first utility UI (high contrast, minimal clutter, crisp status badges, subtle micro-interactions).
- **Layout:**
  - **Top bar:** session status pill (Live / Reconnecting), connected peer count & device labels, QR/Share trigger, Sync Direction toggle, prominent "End & Wipe Session" button.
  - **Quick Input Dock (sticky):** instant paste box (text, Ctrl+V screenshots, drag-and-drop files/folders), plus mobile-friendly buttons: Paste Clipboard, Upload Files, Upload Folder, Camera/Photo.
  - **Live Shared Feed:** chronological or filterable cards (All / Text / Photos / Files / Folders), tagged by sender device ("From Android" / "From Windows PC"), with Copy, Preview, Save, and Delete-from-Session actions.
  - **Responsive:** single-column thumb-friendly layout on Android; spacious two-column or grid layout on Windows desktop.

## 7. Project Scope Boundaries

**In scope (MVP v1):**
- Static Vercel deployment, zero backend, zero database.
- Host/Client pairing via Session ID + Passcode + QR code.
- Bi-directional real-time sync of text, images/screenshots, files, and folders.
- 1-click Copy / Save / Expand Folder / Download as ZIP.
- Tab-refresh & reopen session recovery (with credentials) via encrypted local ephemeral storage.
- Hard "End Session" wipe across all connected peers.
- PWA installability + STUN/TURN resilience for Windows & Android.

**Out of scope for v1 (Phase 2 ideas):**
- True invisible background OS clipboard mirroring (would need a companion Chrome extension or a local Windows tray listener bridging into the same WebRTC room).
- Multi-user room chat / audio / screen sharing.
- Cloud backup or permanent history.

## 8. Next-Step Directives (before any production code)

1. **Deep technical research & validation:** verify current stable APIs, limits, and gotchas for Trystero (v0.27+), public relay reliability (Nostr / MQTT / BitTorrent strategies), free TURN limits, OPFS compatibility (Windows Chrome/Edge vs. Android Chrome), `fflate` folder zipping, and Clipboard API permissions on Windows & Android.
2. **Architecture & protocol mapping:** exact data schema for session items (text, image, file, folder manifest), chunked transfer protocol, late-joiner delta sync (rejoining must not re-download already-cached files), encryption key derivation, and failure/recovery state machine.
3. **Edge-case audit:** symmetric NAT, mid-transfer Android screen lock, both devices refreshing simultaneously, 500 MB+ folder transfers, wrong-passcode UX, with exact mitigations.
4. **Implementation roadmap:** folder structure, component tree, and phased build plan.

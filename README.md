# FIRE — QR Routine & Adaptive Rhythm Tracker

Mobile-first, offline-capable QR habit tracker built for GitHub Pages (`https://xchirxg.github.io/fire/`) with local browser cache storage and Wi-Fi backup sync to your laptop.

## Features
- **Zero-Click QR Check-In**: Scan any printed QR with your phone camera to open `?q=<code>` and automatically record the routine, location, and exact time.
- **Multi-Location QRs**: Assign separate QR codes for different places (e.g., Bathroom 1, Bathroom 2, Park Gate).
- **Master Away QR**: Keep one Master QR in your wallet (`?q=away`) to pause home-only routines without breaking your streaks.
- **5-Day Rolling Average & Positive Rewards**: Automatically learns your natural completion time from your last 5 completions, celebrates early or `±10m` on-rhythm scans, and never scolds or breaks streaks for doing a habit later.
- **Automatic Cadence Detection**: Learns daily (`Every day`), multi-day (`Every 2-3d`), and long-cycle (`Every 20d`) habits automatically.
- **GitHub Heatmaps & Time-of-Day Graphs**: Visualizes consistency and completion times per routine.
- **QR Versions 1–4**: Crisp monochrome printable PNG cards + Print All sheet.

## Setup & Hosting on GitHub Pages
1. Push this folder to `https://github.com/XChirxg/fire.git`.
2. On GitHub, go to **Settings → Pages → Build and deployment**, select **Deploy from a branch** (`main`, `/ (root)`).
3. Your live app will be available at `https://xchirxg.github.io/fire/`.

## Backing Up Phone Cache to Your Computer (Same Wi-Fi)
1. Run `python sync_server.py` inside `Desktop\FIRE`.
2. Copy the printed `http://<your-ip>:8765` URL into **QRs & Sync → Computer Wi-Fi Receiver URL** on your phone.
3. Tap **Upload to Computer** anytime to save `backups/latest.json` and timestamped snapshots locally.

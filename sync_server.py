"""
FIRE — Local Wi-Fi Backup Receiver & Static Server
Run on your laptop when your phone is on the same Wi-Fi network:
    python sync_server.py
"""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime
import json
import socket

PORT = 8765
ROOT_DIR = Path(__file__).resolve().parent
BACKUP_DIR = ROOT_DIR / "backups"
BACKUP_DIR.mkdir(exist_ok=True)


def get_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


RECEIVE_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>FIRE — Wi-Fi Sync Receiver</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0d1117; color: #e6edf3; display: flex; align-items: center; justify-content: center; min-height: 100dvh; padding: 20px; }
    .box { max-width: 420px; width: 100%; border: 1px solid #262c36; border-radius: 12px; padding: 20px; background: #151b23; }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0; color: #8b949e; font-size: 14px; line-height: 1.45; }
    .ok { color: #3fb950; font-weight: 600; margin-top: 12px; }
    .err { color: #f85149; font-weight: 600; margin-top: 12px; }
  </style>
</head>
<body>
  <div class="box">
    <h1>FIRE Computer Sync</h1>
    <p id="status">Saving backup to computer...</p>
  </div>
  <script>
    (async () => {
      const el = document.getElementById('status');
      try {
        const hash = window.location.hash || '';
        if (!hash.startsWith('#data=')) {
          el.textContent = 'No backup payload found in URL.';
          el.className = 'err';
          return;
        }
        let b64 = hash.slice(6).replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const jsonStr = new TextDecoder().decode(bytes);

        const res = await fetch('/api/backup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: jsonStr
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const info = await res.json();
        el.textContent = 'Saved successfully to ' + info.filename + ' (and backups/latest.json). You can close this tab.';
        el.className = 'ok';
      } catch (e) {
        el.textContent = 'Sync failed: ' + e.message;
        el.className = 'err';
      }
    })();
  </script>
</body>
</html>
"""


class FireHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def _send_cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors()
        self.end_headers()

    def do_GET(self):
        if self.path.split("?")[0] == "/receive":
            body = RECEIVE_HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        if self.path.split("?")[0] != "/api/backup":
            self.send_error(404, "Not found")
            return
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except Exception:
            self.send_error(400, "Invalid JSON")
            return

        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        snap_name = f"fire-backup-{stamp}.json"
        snap_path = BACKUP_DIR / snap_name
        latest_path = BACKUP_DIR / "latest.json"

        pretty = json.dumps(parsed, indent=2, ensure_ascii=False)
        snap_path.write_text(pretty, encoding="utf-8")
        latest_path.write_text(pretty, encoding="utf-8")

        resp = json.dumps({"ok": True, "filename": f"backups/{snap_name}"}).encode("utf-8")
        self.send_response(200)
        self._send_cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(resp)))
        self.end_headers()
        self.wfile.write(resp)


if __name__ == "__main__":
    ip = get_lan_ip()
    print(f"FIRE Wi-Fi Sync Server running:")
    print(f"  Sync URL for phone : http://{ip}:{PORT}")
    print(f"  Backups saved into : {BACKUP_DIR}")
    ThreadingHTTPServer(("0.0.0.0", PORT), FireHandler).serve_forever()

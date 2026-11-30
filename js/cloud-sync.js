// Wi-Fi Computer Backup & Future Firebase Cloud Sync Adapter

export async function uploadBackupToComputer(state, syncUrl) {
  const cleanUrl = (syncUrl || '').trim().replace(/\/+$/, '');
  if (!cleanUrl) {
    return { ok: false, reason: 'missing_url', message: 'Enter your computer Wi-Fi Sync URL first.' };
  }

  const payload = {
    app: 'FIRE',
    exportedAt: new Date().toISOString(),
    data: state
  };
  const bodyStr = JSON.stringify(payload);

  try {
    const res = await fetch(`${cleanUrl}/api/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const result = await res.json().catch(() => ({}));
    return {
      ok: true,
      mode: 'direct',
      filename: result.filename || 'latest.json',
      message: `Saved to computer (${result.filename || 'backups/latest.json'}).`
    };
  } catch (err) {
    // If hosted on HTTPS (GitHub Pages) and computer is HTTP LAN, browsers block fetch() via Mixed Content.
    // Top-level navigation to /receive#<base64> delivers the data cleanly on the same Wi-Fi network.
    const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const isHttpTarget = cleanUrl.startsWith('http://');
    if (isHttpsPage && isHttpTarget) {
      const bytes = new TextEncoder().encode(bodyStr);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const receiveUrl = `${cleanUrl}/receive#data=${b64}`;
      return {
        ok: false,
        reason: 'mixed_content',
        receiveUrl,
        message: 'HTTPS pages cannot background-POST to a local HTTP address. Tap "Open Wi-Fi Receiver" to finish saving on your computer.'
      };
    }
    return {
      ok: false,
      reason: 'network',
      message: `Could not reach ${cleanUrl}. Check that sync_server.py is running on the same Wi-Fi.`
    };
  }
}

export function downloadBackupJson(state) {
  const payload = {
    app: 'FIRE',
    exportedAt: new Date().toISOString(),
    data: state
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  a.href = url;
  a.download = `fire-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Future Firebase Sync Interface (ready to connect when you create a Firebase project)
export const FirebaseSync = {
  isConfigured(state) {
    try {
      if (!state?.settings?.firebaseConfig) return false;
      const cfg = JSON.parse(state.settings.firebaseConfig);
      return Boolean(cfg && cfg.apiKey && cfg.projectId);
    } catch {
      return false;
    }
  },
  getStatusLabel(state) {
    return this.isConfigured(state)
      ? 'Firebase config saved (ready to connect SDK)'
      : 'Local cache mode (Firebase slot ready for future setup)';
  }
};

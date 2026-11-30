// Local cache persistence (localStorage + IndexedDB mirror) and defaults

const STORAGE_KEY = 'fire_routine_data_v1';
const DB_NAME = 'fire_routine_db';
const DB_STORE = 'state';
const DEFAULT_GITHUB_URL = 'https://xchirxg.github.io/fire/';

export function getDefaultBaseUrl() {
  if (typeof window !== 'undefined' && window.location) {
    const { protocol, hostname, origin, pathname } = window.location;
    if (protocol.startsWith('http') && hostname !== 'localhost' && hostname !== '127.0.0.1') {
      const cleanPath = pathname.endsWith('index.html')
        ? pathname.slice(0, -'index.html'.length)
        : pathname.endsWith('/')
          ? pathname
          : `${pathname}/`;
      return `${origin}${cleanPath}`;
    }
  }
  return DEFAULT_GITHUB_URL;
}

export function createInitialState() {
  return {
    version: 1,
    settings: {
      theme: 'dark',
      baseUrl: getDefaultBaseUrl(),
      syncUrl: '',
      firebaseConfig: '',
      lastBackupAt: null
    },
    masterAwayCode: 'away',
    awayDates: [],
    routines: [
      {
        id: 'r_wake',
        name: 'Wake Up',
        icon: 'sunrise',
        homeOnly: true,
        order: 1,
        locations: [
          { id: 'loc_w1', code: 'w1', label: 'Bedroom' }
        ]
      },
      {
        id: 'r_bath',
        name: 'Bathing',
        icon: 'droplets',
        homeOnly: true,
        order: 2,
        locations: [
          { id: 'loc_b1', code: 'b1', label: 'Bathroom 1' },
          { id: 'loc_b2', code: 'b2', label: 'Bathroom 2' }
        ]
      },
      {
        id: 'r_walk',
        name: 'Morning Walk',
        icon: 'footprints',
        homeOnly: false,
        order: 3,
        locations: [
          { id: 'loc_p1', code: 'p1', label: 'Park Gate' }
        ]
      }
    ],
    logs: []
  };
}

function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('No IndexedDB'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(DB_STORE)) {
        req.result.createObjectStore(DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveToIdb(state) {
  try {
    const db = await openIdb();
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(state, STORAGE_KEY);
  } catch {
    // IndexedDB is a secondary mirror; ignore if unavailable
  }
}

export async function loadFromIdbFallback() {
  try {
    const db = await openIdb();
    return await new Promise((resolve) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).get(STORAGE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export function normalizeState(raw) {
  const base = createInitialState();
  if (!raw || typeof raw !== 'object') return base;
  return {
    version: 1,
    settings: { ...base.settings, ...(raw.settings || {}) },
    masterAwayCode: raw.masterAwayCode || 'away',
    awayDates: Array.isArray(raw.awayDates) ? Array.from(new Set(raw.awayDates)).sort() : [],
    routines: Array.isArray(raw.routines) ? raw.routines : base.routines,
    logs: Array.isArray(raw.logs) ? raw.logs : []
  };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    return normalizeState(JSON.parse(raw));
  } catch {
    return createInitialState();
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Quota edge case
  }
  saveToIdb(state);
}

export function generateShortCode(existingCodes) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < chars.length; i++) {
    for (let j = 0; j < chars.length; j++) {
      const code = chars[i] + chars[j];
      if (!existingCodes.has(code)) return code;
    }
  }
  return 'q' + Math.random().toString(36).slice(2, 5);
}

export function getAllUsedCodes(state) {
  const set = new Set([state.masterAwayCode || 'away']);
  for (const r of state.routines) {
    for (const loc of r.locations || []) {
      set.add(loc.code);
    }
  }
  return set;
}

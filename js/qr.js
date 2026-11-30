// Spec-compliant QR Code Generator (Versions 1 to 4, EC Levels L and M)
// Supports Numeric, Alphanumeric, and UTF-8 Byte modes, auto-selecting the
// lowest version (V1 21x21 up to V4 33x33) for crisp low-DPI printing.

const ALPHANUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

// Format specs: [totalCodewords, dataCodewords, ecPerBlock, blocks]
const VERSION_SPECS = {
  1: { size: 21, align: [], L: [26, 19, 7, 1], M: [26, 16, 10, 1] },
  2: { size: 25, align: [6, 18], L: [44, 34, 10, 1], M: [44, 28, 16, 1] },
  3: { size: 29, align: [6, 22], L: [70, 55, 15, 1], M: [70, 44, 26, 1] },
  4: { size: 33, align: [6, 26], L: [100, 80, 20, 1], M: [100, 64, 18, 2] }
};

// Format information strings (15 bits, masked with 0x5412), precomputed per EC + mask (0..7)
// EC indicators: L = 01, M = 00
const FORMAT_BITS = {
  L: [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976],
  M: [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0]
};

// GF(256) log / antilog tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(deg) {
  let poly = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function detectMode(text) {
  if (/^[0-9]+$/.test(text)) return 'numeric';
  let isAlpha = true;
  for (let i = 0; i < text.length; i++) {
    if (!ALPHANUM.includes(text[i])) {
      isAlpha = false;
      break;
    }
  }
  return isAlpha ? 'alphanumeric' : 'byte';
}

function encodeDataBits(text, mode) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  if (mode === 'numeric') {
    pushBits(0b0001, 4);
    pushBits(text.length, 10);
    for (let i = 0; i < text.length; i += 3) {
      const chunk = text.slice(i, i + 3);
      const val = parseInt(chunk, 10);
      pushBits(val, chunk.length === 3 ? 10 : chunk.length === 2 ? 7 : 4);
    }
  } else if (mode === 'alphanumeric') {
    pushBits(0b0010, 4);
    pushBits(text.length, 9);
    for (let i = 0; i < text.length; i += 2) {
      if (i + 1 < text.length) {
        const val = ALPHANUM.indexOf(text[i]) * 45 + ALPHANUM.indexOf(text[i + 1]);
        pushBits(val, 11);
      } else {
        pushBits(ALPHANUM.indexOf(text[i]), 6);
      }
    }
  } else {
    const bytes = new TextEncoder().encode(text);
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
  }
  return bits;
}

function buildCodewords(text, preferredEc = 'M') {
  const mode = detectMode(text);
  const rawBits = encodeDataBits(text, mode);

  // Pick lowest version 1..4; try preferredEc first, then fallback to L if needed
  const ecOrder = preferredEc === 'M' ? ['M', 'L'] : ['L'];
  for (const ec of ecOrder) {
    for (let ver = 1; ver <= 4; ver++) {
      const [, dataCount, ecPerBlock, blocks] = VERSION_SPECS[ver][ec];
      if (rawBits.length <= dataCount * 8) {
        const bits = rawBits.slice();
        const capBits = dataCount * 8;
        const termLen = Math.min(4, capBits - bits.length);
        for (let i = 0; i < termLen; i++) bits.push(0);
        while (bits.length % 8 !== 0) bits.push(0);
        const padBytes = [0xec, 0x11];
        let p = 0;
        while (bits.length < capBits) {
          const b = padBytes[p++ % 2];
          for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
        }

        const dataBytes = new Uint8Array(dataCount);
        for (let i = 0; i < dataCount; i++) {
          let byte = 0;
          for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
          dataBytes[i] = byte;
        }

        // Split into blocks & interleave
        const blockDataSize = Math.floor(dataCount / blocks);
        const dataBlocks = [];
        const ecBlocks = [];
        for (let b = 0; b < blocks; b++) {
          const slice = dataBytes.slice(b * blockDataSize, (b + 1) * blockDataSize);
          dataBlocks.push(slice);
          ecBlocks.push(rsEncode(slice, ecPerBlock));
        }

        const finalBytes = [];
        for (let i = 0; i < blockDataSize; i++) {
          for (let b = 0; b < blocks; b++) finalBytes.push(dataBlocks[b][i]);
        }
        for (let i = 0; i < ecPerBlock; i++) {
          for (let b = 0; b < blocks; b++) finalBytes.push(ecBlocks[b][i]);
        }

        return { version: ver, ec, mode, codewords: finalBytes };
      }
    }
  }
  return null;
}

function createMatrix(version) {
  const { size, align } = VERSION_SPECS[version];
  const modules = Array.from({ length: size }, () => new Int8Array(size)); // 0=unset, 1=dark, -1=light
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFixed = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : -1;
    reserved[r][c] = 1;
  };

  // Finder patterns + separators
  const placeFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const inSep = r === -1 || r === 7 || c === -1 || c === 7;
        setFixed(rr, cc, !inSep && (inBorder || inCenter));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }

  // Alignment patterns (V2-V4 only overlap finders except bottom-right pair)
  if (align.length >= 2) {
    const center = align[1];
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
        setFixed(center + dr, center + dc, dark);
      }
    }
  }

  // Dark module
  setFixed(size - 8, 8, true);

  // Reserve format info cells
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    if (i < 7) reserved[size - 1 - i][8] = 1;
  }

  return { size, modules, reserved };
}

function placeDataBits(matrix, codewords) {
  const { size, modules, reserved } = matrix;
  const bits = [];
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1);
  }

  let idx = 0;
  let dirUp = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // Skip vertical timing column
    for (let step = 0; step < size; step++) {
      const r = dirUp ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[r][c]) {
          const bit = idx < bits.length ? bits[idx++] : 0;
          modules[r][c] = bit ? 1 : -1;
        }
      }
    }
    dirUp = !dirUp;
  }
}

function applyMaskAndFormat(matrix, ec, maskId) {
  const { size, modules, reserved } = matrix;
  const out = modules.map((row) => Int8Array.from(row));

  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ][maskId];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && maskFn(r, c)) {
        out[r][c] = -out[r][c];
      }
    }
  }

  // Write 15-bit format string
  const fmt = FORMAT_BITS[ec][maskId];
  const bitAt = (i) => ((fmt >> i) & 1 ? 1 : -1);

  // Horizontal & vertical around top-left finder
  const horiz = [0, 1, 2, 3, 4, 5, 7, 8, size - 8, size - 7, size - 6, size - 5, size - 4, size - 3, size - 2, size - 1];
  // 15 bits: MSB (14) to LSB (0)
  const topLeftRow8Cols = [0, 1, 2, 3, 4, 5, 7, 8];
  for (let i = 0; i < 8; i++) out[8][topLeftRow8Cols[i]] = bitAt(14 - i);
  const topRightRow8Cols = [size - 8, size - 7, size - 6, size - 5, size - 4, size - 3, size - 2, size - 1];
  // Top-right uses bits 7..0; top-left col 8 uses bits 8..14
  for (let i = 0; i < 8; i++) out[8][topRightRow8Cols[i]] = bitAt(7 - i);

  const botLeftCol8Rows = [size - 1, size - 2, size - 3, size - 4, size - 5, size - 6, size - 7];
  for (let i = 0; i < 7; i++) out[botLeftCol8Rows[i]][8] = bitAt(14 - i);
  const topLeftCol8Rows = [8, 7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 8; i++) out[topLeftCol8Rows[i]][8] = bitAt(7 - i);
  void horiz;

  return out;
}

function scoreMask(grid) {
  const n = grid.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules
  for (let r = 0; r < n; r++) {
    let runR = 1;
    let runC = 1;
    for (let i = 1; i < n; i++) {
      if (grid[r][i] === grid[r][i - 1]) {
        runR++;
        if (runR === 5) penalty += 3;
        else if (runR > 5) penalty += 1;
      } else runR = 1;

      if (grid[i][r] === grid[i - 1][r]) {
        runC++;
        if (runC === 5) penalty += 3;
        else if (runC > 5) penalty += 1;
      } else runC = 1;
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like patterns 1011101 + 4 lights
  const isPat = (arr) => {
    const s = arr.map((x) => (x > 0 ? '1' : '0')).join('');
    return s === '10111010000' || s === '00001011101';
  };
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) {
      if (isPat(grid[r].slice(c, c + 11))) penalty += 40;
      const colSlice = [];
      for (let k = 0; k < 11; k++) colSlice.push(grid[c + k][r]);
      if (isPat(colSlice)) penalty += 40;
    }
  }

  // Rule 4: dark ratio
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (grid[r][c] > 0) dark++;
  }
  const pct = (dark * 100) / (n * n);
  const prev5 = Math.floor(pct / 5) * 5;
  const next5 = prev5 + 5;
  penalty += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;

  return penalty;
}

export function encodeQR(text, preferredEc = 'M') {
  const built = buildCodewords(text, preferredEc);
  if (!built) {
    return {
      error: 'URL too long for QR Version 4 (max ~78 bytes). Shorten the Base URL or code.',
      maxBytes: 78
    };
  }
  const matrix = createMatrix(built.version);
  placeDataBits(matrix, built.codewords);

  let bestGrid = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMaskAndFormat(matrix, built.ec, mask);
    const s = scoreMask(candidate);
    if (s < bestScore) {
      bestScore = s;
      bestGrid = candidate;
    }
  }

  return {
    version: built.version,
    size: VERSION_SPECS[built.version].size,
    ec: built.ec,
    mode: built.mode,
    grid: bestGrid
  };
}

/**
 * Renders a crisp, print-ready monochrome QR card PNG data URL.
 * Uses integer pixel scaling (zero anti-aliasing blur) for low-quality printers.
 */
export function renderQrCardDataUrl({ url, title, subtitle, meta, preferredEc = 'M' }) {
  const encoded = encodeQR(url, preferredEc);
  if (encoded.error) return { error: encoded.error };

  const { grid, size, version, ec } = encoded;
  const quiet = 4;
  const totalModules = size + quiet * 2;
  const scale = Math.max(8, Math.floor(280 / totalModules)); // Crisp integer module size
  const qrPx = totalModules * scale;
  const padX = 24;
  const padTop = 22;
  const labelHeight = 84;
  const width = qrPx + padX * 2;
  const height = padTop + qrPx + labelHeight;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  // Solid white background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // Subtle cut border
  ctx.strokeStyle = '#d0d7de';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, height - 2);

  // Draw crisp integer-aligned QR modules
  ctx.fillStyle = '#000000';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c] > 0) {
        ctx.fillRect(
          padX + (c + quiet) * scale,
          padTop + (r + quiet) * scale,
          scale,
          scale
        );
      }
    }
  }

  // Printed text labels below QR (no emojis, high contrast)
  const textCenterX = width / 2;
  let y = padTop + qrPx + 22;
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.font = 'bold 18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(String(title || '').toUpperCase().slice(0, 26), textCenterX, y);

  y += 22;
  ctx.fillStyle = '#222222';
  ctx.font = '600 14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(String(subtitle || '').toUpperCase().slice(0, 30), textCenterX, y);

  y += 20;
  ctx.fillStyle = '#555555';
  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillText(`${meta || ''}  V${version}-${ec} ${size}x${size}`.trim(), textCenterX, y);

  return {
    dataUrl: canvas.toDataURL('image/png'),
    version,
    size,
    ec
  };
}

/**
 * Minimal pure-JS QR Code SVG generator (ISO/IEC 18004, Byte mode, ECC Level L, Versions 1-10).
 * Zero external dependencies so LAN QR codes work completely offline.
 */
(function (global) {
  const VERSIONS = [
    null,
    { size: 21, total: 26, ecPerBlock: 7, blocks: [[1, 19]], align: [] },
    { size: 25, total: 44, ecPerBlock: 10, blocks: [[1, 34]], align: [6, 18] },
    { size: 29, total: 70, ecPerBlock: 15, blocks: [[1, 55]], align: [6, 22] },
    { size: 33, total: 100, ecPerBlock: 20, blocks: [[1, 80]], align: [6, 26] },
    { size: 37, total: 134, ecPerBlock: 26, blocks: [[1, 108]], align: [6, 30] },
    { size: 41, total: 172, ecPerBlock: 18, blocks: [[2, 68]], align: [6, 34] },
    { size: 45, total: 196, ecPerBlock: 20, blocks: [[2, 78]], align: [6, 22, 38] },
    { size: 49, total: 242, ecPerBlock: 24, blocks: [[2, 97]], align: [6, 24, 42] },
    { size: 53, total: 292, ecPerBlock: 30, blocks: [[2, 116]], align: [6, 26, 46] },
    { size: 57, total: 346, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] },
  ];

  // GF(256) with primitive polynomial 0x11d
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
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

  function rsComputeRemainder(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const res = new Uint8Array(data.length + ecCount);
    res.set(data, 0);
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

  function encodeDataBytes(text) {
    const utf8 = new TextEncoder().encode(text);
    let version = -1;
    for (let v = 1; v < VERSIONS.length; v++) {
      const dataCap = VERSIONS[v].blocks.reduce((sum, [cnt, cw]) => sum + cnt * cw, 0);
      const headerBits = v <= 9 ? 12 : 20; // 4 mode + 8/16 count
      const neededBytes = Math.ceil((headerBits + utf8.length * 8) / 8);
      if (neededBytes <= dataCap) {
        version = v;
        break;
      }
    }
    if (version === -1) {
      throw new Error('URL quá dài để tạo mã QR');
    }

    const spec = VERSIONS[version];
    const dataCap = spec.blocks.reduce((sum, [cnt, cw]) => sum + cnt * cw, 0);
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >> i) & 1);
      }
    };

    // Byte mode indicator (0100)
    pushBits(0b0100, 4);
    pushBits(utf8.length, version <= 9 ? 8 : 16);
    for (const b of utf8) pushBits(b, 8);

    const maxBits = dataCap * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
      dataBytes.push(byte);
    }

    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (dataBytes.length < dataCap) {
      dataBytes.push(padBytes[padIdx % 2]);
      padIdx++;
    }

    // Split into RS blocks
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [count, cw] of spec.blocks) {
      for (let i = 0; i < count; i++) {
        const block = Uint8Array.from(dataBytes.slice(offset, offset + cw));
        offset += cw;
        dataBlocks.push(block);
        ecBlocks.push(rsComputeRemainder(block, spec.ecPerBlock));
      }
    }

    const finalCodewords = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const b of dataBlocks) {
        if (i < b.length) finalCodewords.push(b[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (const ec of ecBlocks) {
        finalCodewords.push(ec[i]);
      }
    }

    return { version, spec, codewords: finalCodewords };
  }

  function createEmptyMatrix(size) {
    return Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  }

  function placeFinder(matrix, reserved, r0, c0) {
    const size = matrix.length;
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        matrix[r][c] = inOuter && (isBorder || isCore) ? 1 : 0;
        reserved[r][c] = 1;
      }
    }
  }

  function placeAlignment(matrix, reserved, rCenter, cCenter) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const r = rCenter + dr;
        const c = cCenter + dc;
        const isEdge = Math.abs(dr) === 2 || Math.abs(dc) === 2;
        const isCenter = dr === 0 && dc === 0;
        matrix[r][c] = isEdge || isCenter ? 1 : 0;
        reserved[r][c] = 1;
      }
    }
  }

  function bchFormatBits(maskPattern) {
    // Error correction Level L = 01 (bits 01 << 3 | mask)
    const data = (0b01 << 3) | maskPattern;
    let d = data << 10;
    const gen = 0b10100110111;
    for (let i = 14; i >= 10; i--) {
      if ((d >> i) & 1) {
        d ^= gen << (i - 10);
      }
    }
    return ((data << 10) | d) ^ 0b101010000010010;
  }

  function bchVersionBits(version) {
    let d = version << 12;
    const gen = 0b1111100100101;
    for (let i = 17; i >= 12; i--) {
      if ((d >> i) & 1) {
        d ^= gen << (i - 12);
      }
    }
    return (version << 12) | d;
  }

  function placeFormatInfo(matrix, maskPattern) {
    const size = matrix.length;
    const bits = bchFormatBits(maskPattern);
    const getBit = (i) => (bits >> i) & 1;

    // Top-left & mirrors
    for (let i = 0; i <= 5; i++) matrix[8][i] = getBit(14 - i);
    matrix[8][7] = getBit(8);
    matrix[8][8] = getBit(7);
    matrix[7][8] = getBit(6);
    for (let i = 0; i <= 5; i++) matrix[5 - i][8] = getBit(5 - i);

    for (let i = 0; i <= 6; i++) matrix[size - 1 - i][8] = getBit(14 - i);
    for (let i = 0; i <= 7; i++) matrix[8][size - 8 + i] = getBit(7 - i);
  }

  function placeVersionInfo(matrix, reserved, version) {
    if (version < 7) return;
    const size = matrix.length;
    const bits = bchVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (bits >> i) & 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      matrix[a][size - 11 + b] = bit;
      reserved[a][size - 11 + b] = 1;
      matrix[size - 11 + b][a] = bit;
      reserved[size - 11 + b][a] = 1;
    }
  }

  function buildQrMatrix(text) {
    const { version, spec, codewords } = encodeDataBytes(text);
    const size = spec.size;
    const base = createEmptyMatrix(size);
    const reserved = createEmptyMatrix(size);
    for (let r = 0; r < size; r++) reserved[r].fill(0);

    placeFinder(base, reserved, 0, 0);
    placeFinder(base, reserved, 0, size - 7);
    placeFinder(base, reserved, size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      const val = i % 2 === 0 ? 1 : 0;
      base[6][i] = val;
      reserved[6][i] = 1;
      base[i][6] = val;
      reserved[i][6] = 1;
    }

    // Dark module
    base[size - 8][8] = 1;
    reserved[size - 8][8] = 1;

    // Alignment patterns
    const pos = spec.align;
    for (const r of pos) {
      for (const c of pos) {
        if (reserved[r][c]) continue;
        placeAlignment(base, reserved, r, c);
      }
    }

    // Reserve format info cells
    for (let i = 0; i <= 8; i++) {
      if (!reserved[8][i]) reserved[8][i] = 1;
      if (!reserved[i][8]) reserved[i][8] = 1;
    }
    for (let i = size - 8; i < size; i++) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }

    placeVersionInfo(base, reserved, version);

    // Place data bits
    const allBits = [];
    for (const cw of codewords) {
      for (let b = 7; b >= 0; b--) {
        allBits.push((cw >> b) & 1);
      }
    }

    let bitIdx = 0;
    let upward = true;
    for (let rightCol = size - 1; rightCol > 0; rightCol -= 2) {
      if (rightCol === 6) rightCol--; // Skip vertical timing column
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dc = 0; dc < 2; dc++) {
          const c = rightCol - dc;
          if (!reserved[r][c]) {
            base[r][c] = bitIdx < allBits.length ? allBits[bitIdx] : 0;
            bitIdx++;
          }
        }
      }
      upward = !upward;
    }

    // Mask evaluation (0..7)
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (_r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    let bestMatrix = null;
    let bestPenalty = Infinity;

    for (let m = 0; m < 8; m++) {
      const mat = base.map((row) => Int8Array.from(row));
      const fn = maskFn[m];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!reserved[r][c] && fn(r, c)) {
            mat[r][c] ^= 1;
          }
        }
      }
      placeFormatInfo(mat, m);

      const penalty = evaluatePenalty(mat);
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestMatrix = mat;
      }
    }

    return bestMatrix;
  }

  function evaluatePenalty(mat) {
    const n = mat.length;
    let penalty = 0;

    // Rule 1: 5+ consecutive same-color modules in row or col
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (mat[r][c] === mat[r][c - 1]) {
          run++;
        } else {
          if (run >= 5) penalty += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) penalty += 3 + (run - 5);
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (mat[r][c] === mat[r - 1][c]) {
          run++;
        } else {
          if (run >= 5) penalty += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) penalty += 3 + (run - 5);
    }

    // Rule 2: 2x2 blocks
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }

    // Rule 4: dark ratio
    let dark = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c] === 1) dark++;
      }
    }
    const pct = (dark * 100) / (n * n);
    const k = Math.floor(Math.abs(pct - 50) / 5);
    penalty += k * 10;

    return penalty;
  }

  function renderQrSvg(text, pxSize = 220) {
    const mat = buildQrMatrix(text);
    const n = mat.length;
    const quiet = 4;
    const total = n + quiet * 2;
    let pathD = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c] === 1) {
          pathD += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pxSize}" height="${pxSize}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${pathD}" fill="#0f172a"/></svg>`;
  }

  global.ApkQr = { renderSvg: renderQrSvg, buildMatrix: buildQrMatrix };
})(window);

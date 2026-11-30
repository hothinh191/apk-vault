const fs = require('node:fs');
const zlib = require('node:zlib');

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

const CHUNK_AXML_FILE = 0x0003;
const CHUNK_STRING_POOL = 0x0001;
const CHUNK_RESOURCE_MAP = 0x0180;
const CHUNK_START_ELEMENT = 0x0102;

const ATTR_MIN_SDK = 0x0101020c;
const ATTR_VERSION_CODE = 0x0101021b;
const ATTR_VERSION_NAME = 0x0101021c;
const ATTR_TARGET_SDK = 0x01010270;
const ATTR_LABEL = 0x01010001;

const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

/**
 * Find End of Central Directory and locate named entries inside a ZIP/APK file.
 * Reads only the ZIP directory and target entries rather than loading the entire APK into RAM.
 * @param {string} filePath
 */
function readZipEntriesMeta(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const fileSize = stat.size;
    if (fileSize < 22) {
      return { validZip: false, entries: [] };
    }

    const tailSize = Math.min(fileSize, 65536 + 22);
    const tailOffset = fileSize - tailSize;
    const tailBuf = Buffer.allocUnsafe(tailSize);
    fs.readSync(fd, tailBuf, 0, tailSize, tailOffset);

    let eocdPos = -1;
    for (let i = tailSize - 22; i >= 0; i--) {
      if (tailBuf.readUInt32LE(i) === EOCD_SIGNATURE) {
        const commentLen = tailBuf.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tailSize) {
          eocdPos = i;
          break;
        }
      }
    }

    if (eocdPos === -1) {
      return { validZip: false, entries: [] };
    }

    const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);
    if (cdOffset + cdSize > fileSize) {
      return { validZip: false, entries: [] };
    }

    const cdBuf = Buffer.allocUnsafe(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

    const entries = [];
    let offset = 0;
    while (offset + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(offset) !== CD_SIGNATURE) break;
      const compressionMethod = cdBuf.readUInt16LE(offset + 10);
      const compressedSize = cdBuf.readUInt32LE(offset + 20);
      const uncompressedSize = cdBuf.readUInt32LE(offset + 24);
      const nameLen = cdBuf.readUInt16LE(offset + 28);
      const extraLen = cdBuf.readUInt16LE(offset + 30);
      const commentLen = cdBuf.readUInt16LE(offset + 32);
      const localHeaderOffset = cdBuf.readUInt32LE(offset + 42);

      const name = cdBuf.toString('utf8', offset + 46, offset + 46 + nameLen);
      entries.push({
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });

      offset += 46 + nameLen + extraLen + commentLen;
    }

    return { validZip: true, entries };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Extract a single ZIP entry into a Buffer.
 * @param {string} filePath
 * @param {{ compressionMethod: number, compressedSize: number, localHeaderOffset: number }} entry
 */
function extractZipEntry(filePath, entry) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const lfh = Buffer.allocUnsafe(30);
    fs.readSync(fd, lfh, 0, 30, entry.localHeaderOffset);
    if (lfh.readUInt32LE(0) !== LFH_SIGNATURE) {
      throw new Error('Invalid local file header');
    }
    const nameLen = lfh.readUInt16LE(26);
    const extraLen = lfh.readUInt16LE(28);
    const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;

    const compressed = Buffer.allocUnsafe(entry.compressedSize);
    fs.readSync(fd, compressed, 0, entry.compressedSize, dataStart);

    if (entry.compressionMethod === 0) {
      return compressed;
    }
    if (entry.compressionMethod === 8) {
      return zlib.inflateRawSync(compressed);
    }
    throw new Error(`Unsupported compression method: ${entry.compressionMethod}`);
  } finally {
    fs.closeSync(fd);
  }
}

function readLength8(buf, pos) {
  let len = buf.readUInt8(pos);
  let bytes = 1;
  if ((len & 0x80) !== 0) {
    len = ((len & 0x7f) << 8) | buf.readUInt8(pos + 1);
    bytes = 2;
  }
  return { len, bytes };
}

function readLength16(buf, pos) {
  let len = buf.readUInt16LE(pos);
  let bytes = 2;
  if ((len & 0x8000) !== 0) {
    len = ((len & 0x7fff) << 16) | buf.readUInt16LE(pos + 2);
    bytes = 4;
  }
  return { len, bytes };
}

function parseStringPool(buf, chunkStart, headerSize) {
  const stringCount = buf.readUInt32LE(chunkStart + 8);
  const flags = buf.readUInt32LE(chunkStart + 16);
  const stringsStart = buf.readUInt32LE(chunkStart + 20);
  const isUtf8 = (flags & (1 << 8)) !== 0;

  const offsetsBase = chunkStart + headerSize;
  const dataBase = chunkStart + stringsStart;
  const strings = new Array(stringCount);

  for (let i = 0; i < stringCount; i++) {
    const strOffset = buf.readUInt32LE(offsetsBase + i * 4);
    let pos = dataBase + strOffset;
    if (pos >= buf.length) {
      strings[i] = '';
      continue;
    }

    if (isUtf8) {
      const charInfo = readLength8(buf, pos);
      pos += charInfo.bytes;
      const byteInfo = readLength8(buf, pos);
      pos += byteInfo.bytes;
      const end = Math.min(pos + byteInfo.len, buf.length);
      strings[i] = buf.toString('utf8', pos, end);
    } else {
      const charInfo = readLength16(buf, pos);
      pos += charInfo.bytes;
      const end = Math.min(pos + charInfo.len * 2, buf.length);
      strings[i] = buf.toString('utf16le', pos, end);
    }
  }

  return strings;
}

/**
 * Parse binary AndroidManifest.xml (AXML).
 * @param {Buffer} buf
 */
function parseBinaryManifest(buf) {
  if (buf.length < 8 || buf.readUInt16LE(0) !== CHUNK_AXML_FILE) {
    return null;
  }

  const totalSize = Math.min(buf.readUInt32LE(4), buf.length);
  let pos = buf.readUInt16LE(2);
  let strings = [];
  let resourceIds = [];

  const result = {
    packageName: '',
    versionName: '',
    versionCode: null,
    minSdk: null,
    targetSdk: null,
    appLabel: '',
  };

  while (pos + 8 <= totalSize) {
    const chunkType = buf.readUInt16LE(pos);
    const headerSize = buf.readUInt16LE(pos + 2);
    const chunkSize = buf.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > totalSize) break;

    if (chunkType === CHUNK_STRING_POOL) {
      strings = parseStringPool(buf, pos, headerSize);
    } else if (chunkType === CHUNK_RESOURCE_MAP) {
      const count = Math.floor((chunkSize - headerSize) / 4);
      resourceIds = new Array(count);
      for (let i = 0; i < count; i++) {
        resourceIds[i] = buf.readUInt32LE(pos + headerSize + i * 4);
      }
    } else if (chunkType === CHUNK_START_ELEMENT) {
      const nameIdx = buf.readInt32LE(pos + 20);
      const elemName = strings[nameIdx] || '';
      const attrStart = buf.readUInt16LE(pos + 24);
      const attrSize = buf.readUInt16LE(pos + 26);
      const attrCount = buf.readUInt16LE(pos + 28);

      const firstAttrOffset = pos + 16 + attrStart;
      for (let i = 0; i < attrCount; i++) {
        const aOff = firstAttrOffset + i * attrSize;
        if (aOff + 20 > pos + chunkSize) break;

        const attrNameIdx = buf.readInt32LE(aOff + 4);
        const rawValueIdx = buf.readInt32LE(aOff + 8);
        const dataType = buf.readUInt8(aOff + 15);
        const data = buf.readUInt32LE(aOff + 16);

        const attrName = strings[attrNameIdx] || '';
        const resId = attrNameIdx >= 0 && attrNameIdx < resourceIds.length ? resourceIds[attrNameIdx] : 0;

        const asString = () => {
          if (dataType === TYPE_STRING && data < strings.length) return strings[data];
          if (rawValueIdx >= 0 && rawValueIdx < strings.length) return strings[rawValueIdx];
          return '';
        };

        const asInt = () => {
          if (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX) {
            return data | 0;
          }
          return null;
        };

        if (elemName === 'manifest') {
          if (attrName === 'package') {
            result.packageName = asString();
          } else if (resId === ATTR_VERSION_CODE || attrName === 'versionCode') {
            const v = asInt();
            if (v !== null) result.versionCode = v;
          } else if (resId === ATTR_VERSION_NAME || attrName === 'versionName') {
            result.versionName = asString();
          }
        } else if (elemName === 'uses-sdk') {
          if (resId === ATTR_MIN_SDK || attrName === 'minSdkVersion') {
            result.minSdk = asInt() ?? (asString() || null);
          } else if (resId === ATTR_TARGET_SDK || attrName === 'targetSdkVersion') {
            result.targetSdk = asInt() ?? (asString() || null);
          }
        } else if (elemName === 'application') {
          if (resId === ATTR_LABEL || attrName === 'label') {
            const lbl = asString();
            if (lbl && !lbl.startsWith('@')) {
              result.appLabel = lbl;
            }
          }
        }
      }
    }

    pos += chunkSize;
  }

  return result;
}

/**
 * Inspect an APK file on disk and extract metadata safely.
 * @param {string} filePath
 */
function inspectApk(filePath) {
  const fallback = {
    validZip: false,
    hasManifest: false,
    hasDex: false,
    entryCount: 0,
    packageName: '',
    versionName: '',
    versionCode: null,
    minSdk: null,
    targetSdk: null,
    appLabel: '',
  };

  try {
    const zip = readZipEntriesMeta(filePath);
    if (!zip.validZip) return fallback;

    const manifestEntry = zip.entries.find((e) => e.name === 'AndroidManifest.xml');
    const hasDex = zip.entries.some((e) => e.name === 'classes.dex' || /^classes\d*\.dex$/.test(e.name));

    const meta = {
      ...fallback,
      validZip: true,
      hasManifest: Boolean(manifestEntry),
      hasDex,
      entryCount: zip.entries.length,
    };

    if (manifestEntry && manifestEntry.uncompressedSize <= 8 * 1024 * 1024) {
      const xmlBuf = extractZipEntry(filePath, manifestEntry);
      const parsed = parseBinaryManifest(xmlBuf);
      if (parsed) {
        Object.assign(meta, parsed);
      }
    }

    return meta;
  } catch {
    return fallback;
  }
}

module.exports = { inspectApk, parseBinaryManifest };

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function extractBoundary(contentType) {
  if (!contentType) return null;
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return match ? (match[1] || match[2]) : null;
}

function parseHeaders(headerText) {
  const headers = {};
  const lines = headerText.split('\r\n');
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    headers[key] = val;
  }

  const disp = headers['content-disposition'] || '';
  const nameMatch = /name="([^"]+)"/i.exec(disp);
  const fileMatch = /filename="([^"]*)"/i.exec(disp);

  return {
    name: nameMatch ? nameMatch[1] : null,
    filename: fileMatch ? path.basename(fileMatch[1]) : null,
    contentType: headers['content-type'] || 'application/octet-stream',
  };
}

/**
 * Streamingly parses multipart/form-data without loading uploaded files into RAM.
 * Writes uploaded file parts to `tmpDir` and returns fields + file metadata.
 * @param {import('node:http').IncomingMessage} req
 * @param {{ tmpDir: string, maxFileBytes?: number, maxFieldBytes?: number }} options
 * @returns {Promise<{ fields: Record<string, string>, files: Array<{ fieldName: string, originalFilename: string, tempPath: string, sizeBytes: number, sha256: string, contentType: string }> }>}
 */
function ensureDir(dir) {
  if (fs.existsSync(dir)) return;
  const parent = path.dirname(dir);
  if (parent && parent !== dir) ensureDir(parent);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
}

function parseMultipart(req, options) {
  const { tmpDir, maxFileBytes = 1024 * 1024 * 1024, maxFieldBytes = 128 * 1024 } = options;
  ensureDir(tmpDir);

  const boundary = extractBoundary(req.headers['content-type']);
  if (!boundary) {
    return Promise.reject(new Error('Thiếu multipart boundary trong Content-Type'));
  }

  const firstDelimiter = Buffer.from(`--${boundary}`);
  const nextDelimiter = Buffer.from(`\r\n--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');

  return new Promise((resolve, reject) => {
    const fields = {};
    const files = [];
    const tempFilesToClean = [];

    let state = 'PREAMBLE'; // PREAMBLE | BOUNDARY_TAIL | HEADERS | BODY | DONE
    let buf = Buffer.alloc(0);
    let currentPart = null;
    let totalFileBytes = 0;
    let settled = false;

    const cleanupTempFiles = () => {
      for (const p of tempFilesToClean) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore cleanup error
        }
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (currentPart && currentPart.stream) {
        try {
          currentPart.stream.destroy();
        } catch {
          // ignore
        }
      }
      cleanupTempFiles();
      reject(err);
    };

    const closeCurrentPart = () => {
      if (!currentPart) return Promise.resolve();
      const part = currentPart;
      currentPart = null;

      if (part.isFile) {
        return new Promise((res, rej) => {
          part.stream.end(() => {
            files.push({
              fieldName: part.name,
              originalFilename: part.filename,
              tempPath: part.tempPath,
              sizeBytes: part.sizeBytes,
              sha256: part.hash.digest('hex'),
              contentType: part.contentType,
            });
            res();
          });
          part.stream.on('error', rej);
        });
      }

      fields[part.name] = Buffer.concat(part.chunks).toString('utf8');
      return Promise.resolve();
    };

    const writePartData = (chunk) => {
      if (!chunk.length || !currentPart) return;
      if (currentPart.isFile) {
        totalFileBytes += chunk.length;
        if (totalFileBytes > maxFileBytes) {
          throw new Error(`Kích thước file vượt quá giới hạn (${Math.round(maxFileBytes / (1024 * 1024))} MB)`);
        }
        currentPart.sizeBytes += chunk.length;
        currentPart.hash.update(chunk);
        currentPart.stream.write(chunk);
      } else {
        currentPart.fieldBytes += chunk.length;
        if (currentPart.fieldBytes > maxFieldBytes) {
          throw new Error('Dữ liệu form vượt quá kích thước cho phép');
        }
        currentPart.chunks.push(chunk);
      }
    };

    let processing = Promise.resolve();

    const processBuffer = async () => {
      while (state !== 'DONE') {
        if (state === 'PREAMBLE') {
          const idx = buf.indexOf(firstDelimiter);
          if (idx === -1) {
            if (buf.length > firstDelimiter.length) {
              buf = buf.subarray(buf.length - firstDelimiter.length);
            }
            return;
          }
          buf = buf.subarray(idx + firstDelimiter.length);
          state = 'BOUNDARY_TAIL';
        } else if (state === 'BOUNDARY_TAIL') {
          if (buf.length < 2) return;
          if (buf[0] === 0x2d && buf[1] === 0x2d) {
            // "--" indicates end of multipart payload
            state = 'DONE';
            return;
          }
          if (buf[0] === 0x0d && buf[1] === 0x0a) {
            buf = buf.subarray(2);
            state = 'HEADERS';
          } else {
            throw new Error('Multipart boundary không hợp lệ');
          }
        } else if (state === 'HEADERS') {
          const sepIdx = buf.indexOf(headerSep);
          if (sepIdx === -1) {
            if (buf.length > 16384) throw new Error('Multipart header quá dài');
            return;
          }
          const headerText = buf.subarray(0, sepIdx).toString('utf8');
          buf = buf.subarray(sepIdx + 4);
          const meta = parseHeaders(headerText);
          if (!meta.name) {
            throw new Error('Thiếu tên trường trong multipart part');
          }

          if (meta.filename !== null) {
            const tempPath = path.join(tmpDir, `upload_${crypto.randomUUID()}.part`);
            tempFilesToClean.push(tempPath);
            currentPart = {
              isFile: true,
              name: meta.name,
              filename: meta.filename || 'app.apk',
              contentType: meta.contentType,
              tempPath,
              stream: fs.createWriteStream(tempPath),
              hash: crypto.createHash('sha256'),
              sizeBytes: 0,
            };
            currentPart.stream.on('error', fail);
          } else {
            currentPart = {
              isFile: false,
              name: meta.name,
              chunks: [],
              fieldBytes: 0,
            };
          }
          state = 'BODY';
        } else if (state === 'BODY') {
          const idx = buf.indexOf(nextDelimiter);
          if (idx !== -1) {
            writePartData(buf.subarray(0, idx));
            await closeCurrentPart();
            buf = buf.subarray(idx + nextDelimiter.length);
            state = 'BOUNDARY_TAIL';
          } else {
            const keepLen = nextDelimiter.length;
            if (buf.length > keepLen) {
              const safeEnd = buf.length - keepLen;
              writePartData(buf.subarray(0, safeEnd));
              buf = buf.subarray(safeEnd);
            }
            return;
          }
        }
      }
    };

    req.on('data', (chunk) => {
      if (settled) return;
      processing = processing
        .then(() => {
          buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
          return processBuffer();
        })
        .catch(fail);
    });

    req.on('end', () => {
      if (settled) return;
      processing = processing
        .then(async () => {
          await processBuffer();
          if (state !== 'DONE') {
            throw new Error('Dữ liệu upload bị ngắt quãng trước khi hoàn tất');
          }
          settled = true;
          resolve({ fields, files });
        })
        .catch(fail);
    });

    req.on('error', fail);
    req.on('aborted', () => fail(new Error('Kết nối upload bị hủy')));
  });
}

module.exports = { parseMultipart };

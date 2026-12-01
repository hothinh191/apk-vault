const fs = require('node:fs');
const https = require('node:https');

const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
const GITHUB_OWNER = (process.env.GITHUB_OWNER || '').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || '').trim();
const GITHUB_BRANCH = (process.env.GITHUB_BRANCH || 'main').trim();
const GITHUB_RELEASE_TAG = (process.env.GITHUB_RELEASE_TAG || 'apk-files').trim();

const GITHUB_ENABLED = Boolean(GITHUB_TOKEN && GITHUB_OWNER && GITHUB_REPO);
const API_BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;

function ghHeaders(extra = {}) {
  return {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'apk-vault-app',
    ...extra
  };
}

// 1. Lấy hoặc tự tạo Release dùng làm kho chứa file APK
async function ensureRelease() {
  const tagUrl = `${API_BASE}/releases/tags/${encodeURIComponent(GITHUB_RELEASE_TAG)}`;
  let res = await fetch(tagUrl, { headers: ghHeaders() });

  if (res.status === 404) {
    res = await fetch(`${API_BASE}/releases`, {
      method: 'POST',
      headers: ghHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        tag_name: GITHUB_RELEASE_TAG,
        target_commitish: GITHUB_BRANCH,
        name: 'APK Vault Storage',
        body: 'Kho lưu trữ file APK tự động',
        draft: false,
        prerelease: false
      })
    });
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub Release error (${res.status}): ${errText}`);
  }
  return await res.json();
}

// 2. Upload file .apk lên GitHub Release bằng Stream thuần node:https (không nạp vào RAM)
async function uploadApkToGitHub(storedFilename, localFilePath) {
  if (!GITHUB_ENABLED) return null;

  const release = await ensureRelease();

  // Xóa asset cũ nếu trùng tên file
  const existing = (release.assets || []).find((a) => a.name === storedFilename);
  if (existing) {
    await fetch(`${API_BASE}/releases/assets/${existing.id}`, {
      method: 'DELETE',
      headers: ghHeaders()
    });
  }

  const stat = fs.statSync(localFilePath);
  const uploadPath = `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/${release.id}/assets?name=${encodeURIComponent(storedFilename)}`;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'uploads.github.com',
        path: uploadPath,
        method: 'POST',
        headers: ghHeaders({
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Length': stat.size
        })
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              const asset = JSON.parse(body);
              resolve(asset.browser_download_url);
            } catch {
              reject(new Error('Phản hồi JSON từ GitHub không hợp lệ'));
            }
          } else {
            reject(new Error(`GitHub Upload APK failed (${res.statusCode}): ${body}`));
          }
        });
      }
    );

    req.on('error', reject);

    const fileStream = fs.createReadStream(localFilePath, { highWaterMark: 64 * 1024 });
    fileStream.on('error', (err) => {
      req.destroy(err);
      reject(err);
    });
    fileStream.pipe(req);
  });
}

// 3. Xóa file .apk khỏi GitHub Release khi xóa ứng dụng trên web
async function deleteApkFromGitHub(storedFilename) {
  if (!GITHUB_ENABLED || !storedFilename) return;
  try {
    const release = await ensureRelease();
    const existing = (release.assets || []).find((a) => a.name === storedFilename);
    if (existing) {
      await fetch(`${API_BASE}/releases/assets/${existing.id}`, {
        method: 'DELETE',
        headers: ghHeaders()
      });
    }
  } catch (err) {
    console.error('GitHub deleteApkFromGitHub error:', err.message);
  }
}

// 4. Kéo danh sách data/apks.json từ GitHub về máy chủ Render khi khởi động
async function syncDbFromGitHub(localJsonPath) {
  if (!GITHUB_ENABLED) return;
  try {
    const url = `${API_BASE}/contents/data/apks.json?ref=${encodeURIComponent(GITHUB_BRANCH)}`;
    const res = await fetch(url, { headers: ghHeaders() });
    if (res.status === 404) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    const decoded = Buffer.from(data.content, 'base64').toString('utf8');
    fs.writeFileSync(localJsonPath, decoded, 'utf8');
  } catch (err) {
    console.error('GitHub syncDbFromGitHub error:', err.message);
  }
}

// 5. Lưu đè data/apks.json lên GitHub mỗi khi thêm/sửa/xóa APK
async function syncDbToGitHub(localJsonPath) {
  if (!GITHUB_ENABLED || !fs.existsSync(localJsonPath)) return;
  try {
    const url = `${API_BASE}/contents/data/apks.json`;
    let sha;

    const getRes = await fetch(`${url}?ref=${encodeURIComponent(GITHUB_BRANCH)}`, {
      headers: ghHeaders()
    });
    if (getRes.ok) {
      const current = await getRes.json();
      sha = current.sha;
    }

    const contentBase64 = Buffer.from(fs.readFileSync(localJsonPath, 'utf8'), 'utf8').toString('base64');
    const putRes = await fetch(url, {
      method: 'PUT',
      headers: ghHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        message: 'chore: sync data/apks.json',
        content: contentBase64,
        branch: GITHUB_BRANCH,
        ...(sha ? { sha } : {})
      })
    });

    if (!putRes.ok) {
      const errText = await putRes.text();
      console.error('GitHub syncDbToGitHub failed:', putRes.status, errText);
    }
  } catch (err) {
    console.error('GitHub syncDbToGitHub error:', err.message);
  }
}

async function getReleaseUploadTarget() {
  if (!GITHUB_ENABLED) return null;
  const release = await ensureRelease();
  return {
    token: GITHUB_TOKEN,
    uploadUrl: `https://uploads.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/${release.id}/assets`
  };
}

module.exports = {
  GITHUB_ENABLED,
  uploadApkToGitHub,
  deleteApkFromGitHub,
  syncDbFromGitHub,
  syncDbToGitHub,
  getReleaseUploadTarget
};

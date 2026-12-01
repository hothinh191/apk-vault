const state = {
  items: [],
  stats: null,
  info: null,
  category: 'all',
  tag: '',
  q: '',
  sort: 'newest',
  pinnedOnly: false,
  selectedFile: null,
};

const els = {
  lanPill: document.getElementById('lanPill'),
  lanSelect: document.getElementById('lanSelect'),
  copyLanBtn: document.getElementById('copyLanBtn'),
  statFiles: document.getElementById('statFiles'),
  statPackages: document.getElementById('statPackages'),
  statSize: document.getElementById('statSize'),
  statDownloads: document.getElementById('statDownloads'),
  searchInput: document.getElementById('searchInput'),
  pinnedOnlyToggle: document.getElementById('pinnedOnlyToggle'),
  sortSelect: document.getElementById('sortSelect'),
  categoryBar: document.getElementById('categoryBar'),
  apkList: document.getElementById('apkList'),
  emptyState: document.getElementById('emptyState'),
  openUploadBtn: document.getElementById('openUploadBtn'),
  emptyUploadBtn: document.getElementById('emptyUploadBtn'),
  uploadModal: document.getElementById('uploadModal'),
  uploadForm: document.getElementById('uploadForm'),
  dropzone: document.getElementById('dropzone'),
  apkFileInput: document.getElementById('apkFileInput'),
  pickFileBtn: document.getElementById('pickFileBtn'),
  changeFileBtn: document.getElementById('changeFileBtn'),
  dropzonePrompt: document.getElementById('dropzonePrompt'),
  dropzoneSelected: document.getElementById('dropzoneSelected'),
  selectedFileName: document.getElementById('selectedFileName'),
  selectedFileSize: document.getElementById('selectedFileSize'),
  uploadProgressWrap: document.getElementById('uploadProgressWrap'),
  uploadProgressFill: document.getElementById('uploadProgressFill'),
  uploadProgressText: document.getElementById('uploadProgressText'),
  submitUploadBtn: document.getElementById('submitUploadBtn'),
  editModal: document.getElementById('editModal'),
  editForm: document.getElementById('editForm'),
  qrModal: document.getElementById('qrModal'),
  qrAppTitle: document.getElementById('qrAppTitle'),
  qrSvgContainer: document.getElementById('qrSvgContainer'),
  qrUrlInput: document.getElementById('qrUrlInput'),
  copyQrUrlBtn: document.getElementById('copyQrUrlBtn'),
  logoutBtn: document.getElementById('logoutBtn'),
  loginModal: document.getElementById('loginModal'),
  loginForm: document.getElementById('loginForm'),
  loginPassword: document.getElementById('loginPassword'),
  toastContainer: document.getElementById('toastContainer'),
};

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

function formatDate(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

async function copyText(text, label = 'Đã sao chép') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label}: ${text}`);
  } catch {
    showToast('Không thể truy cập clipboard', true);
  }
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

async function loadServerInfo() {
  try {
    const res = await fetch('/api/info');
    const data = await res.json();
    state.info = data;

    if (data.authRequired) {
      els.logoutBtn.classList.toggle('hidden', !data.authenticated);
      if (!data.authenticated) {
        openModal('loginModal');
      } else {
        closeModal('loginModal');
      }
    }

    const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
    const urls = [];
    if (!isLocalHost || data.publicUrl) {
      const primaryUrl =
        data.publicUrl &&
        !data.publicUrl.includes('localhost') &&
        !data.publicUrl.includes('127.0.0.1') &&
        !data.publicUrl.includes('<ten-web>')
          ? data.publicUrl
          : window.location.origin;
      urls.push({ url: primaryUrl, label: `${primaryUrl} (Public)` });
    }
    for (const lan of data.lanUrls || []) {
      urls.push({ url: lan.url, label: `${lan.url} (${lan.interface})` });
    }

    els.lanSelect.innerHTML = '';
    if (urls.length === 0) {
      const opt = document.createElement('option');
      opt.value = window.location.origin;
      opt.textContent = window.location.origin;
      els.lanSelect.appendChild(opt);
    } else {
      for (const item of urls) {
        const opt = document.createElement('option');
        opt.value = item.url;
        opt.textContent = item.label;
        els.lanSelect.appendChild(opt);
      }
    }
    return data;
  } catch {
    return null;
  }
}

async function loadApks() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.category !== 'all') params.set('category', state.category);
  if (state.tag) params.set('tag', state.tag);
  if (state.sort) params.set('sort', state.sort);
  if (state.pinnedOnly) params.set('pinnedOnly', 'true');

  try {
    const res = await fetch(`/api/apks?${params.toString()}`);
    if (res.status === 401) {
      openModal('loginModal');
      return;
    }
    const data = await res.json();
    state.items = data.items || [];
    state.stats = data.stats || null;
    renderStats();
    renderCategories();
    renderApkList();
  } catch (err) {
    showToast('Không thể tải danh sách APK', true);
  }
}

function renderStats() {
  if (!state.stats) return;
  els.statFiles.textContent = String(state.stats.totalFiles || 0);
  els.statPackages.textContent = String(state.stats.uniquePackages || 0);
  els.statSize.textContent = formatBytes(state.stats.totalSize || 0);
  els.statDownloads.textContent = String(state.stats.totalDownloads || 0);
}

function renderCategories() {
  const counts = (state.stats && state.stats.categoryCounts) || {};
  const total = (state.stats && state.stats.totalFiles) || 0;
  const categories = Object.keys(counts).sort((a, b) => a.localeCompare(b, 'vi'));

  let html = `<button type="button" class="cat-chip ${state.category === 'all' ? 'active' : ''}" data-cat="all">Tất cả (${total})</button>`;
  for (const cat of categories) {
    html += `<button type="button" class="cat-chip ${state.category === cat ? 'active' : ''}" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)} (${counts[cat]})</button>`;
  }
  if (state.tag) {
    html += `<button type="button" class="cat-chip active" id="clearTagChip">Tag: #${escapeHtml(state.tag)} &times;</button>`;
  }
  els.categoryBar.innerHTML = html;

  els.categoryBar.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.category = btn.getAttribute('data-cat');
      loadApks();
    });
  });

  const clearTagBtn = document.getElementById('clearTagChip');
  if (clearTagBtn) {
    clearTagBtn.addEventListener('click', () => {
      state.tag = '';
      loadApks();
    });
  }
}

function renderApkList() {
  if (state.items.length === 0) {
    els.apkList.innerHTML = '';
    els.emptyState.classList.remove('hidden');
    return;
  }

  els.emptyState.classList.add('hidden');
  els.apkList.innerHTML = state.items
    .map((item) => {
      const initial = (item.appName || 'A').trim().charAt(0).toUpperCase();
      const versionLabel = item.versionName
        ? `v${escapeHtml(item.versionName)}${item.versionCode ? ` (${item.versionCode})` : ''}`
        : item.versionCode
          ? `Code ${item.versionCode}`
          : 'Chưa rõ phiên bản';
      const sdkLabel =
        item.minSdk || item.targetSdk
          ? `Min ${item.minSdk || '?'} · Target ${item.targetSdk || '?'}`
          : 'Không rõ SDK';

      const tagsHtml = (item.tags || [])
        .map((t) => `<span class="badge badge-tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</span>`)
        .join('');

      const shaDisplay = item.sha256 ? escapeHtml(item.sha256) : 'Direct GitHub Release';
      const shaRowHtml = item.sha256
        ? `<div class="sha-row">
            <span class="sha-text" title="SHA-256: ${shaDisplay}">SHA-256: ${shaDisplay}</span>
            <button type="button" class="icon-btn" data-copy="${shaDisplay}">Copy</button>
          </div>`
        : '';

      return `
        <article class="apk-card ${item.pinned ? 'pinned' : ''}" data-id="${escapeHtml(item.id)}">
          <div class="apk-header">
            <div class="apk-title-wrap">
              <div class="apk-avatar">${escapeHtml(initial)}</div>
              <div class="apk-title-meta">
                <h3 class="apk-name">${escapeHtml(item.appName)}</h3>
                <div class="apk-package" data-copy="${escapeHtml(item.packageName || item.originalFilename)}" title="Nhấn để sao chép">
                  ${escapeHtml(item.packageName || item.originalFilename)}
                </div>
              </div>
            </div>
            <button type="button" class="pin-btn ${item.pinned ? 'active' : ''}" data-action="pin" title="${item.pinned ? 'Bỏ ghim' : 'Ghim lên đầu'}">
              ${item.pinned ? '★' : '☆'}
            </button>
          </div>

          <div class="badges">
            <span class="badge badge-version">${versionLabel}</span>
            <span class="badge">${escapeHtml(item.category || 'Ứng dụng')}</span>
            ${item.downloadUrl ? '<span class="badge">GitHub CDN</span>' : item.validApk ? '<span class="badge">APK hợp lệ</span>' : '<span class="badge">Chưa đọc được Manifest</span>'}
            ${tagsHtml}
          </div>

          ${item.notes ? `<p class="apk-notes">${escapeHtml(item.notes)}</p>` : ''}

          <div class="apk-specs">
            <span>Dung lượng: <strong>${formatBytes(item.sizeBytes)}</strong></span>
            <span>Lượt tải: <strong>${item.downloadCount || 0}</strong></span>
            <span>Android SDK: <strong>${escapeHtml(sdkLabel)}</strong></span>
            <span>Tải lên: <strong>${formatDate(item.uploadedAt)}</strong></span>
          </div>

          ${shaRowHtml}

          <div class="apk-actions">
            <a class="btn btn-primary btn-sm" href="/api/apks/${encodeURIComponent(item.id)}/download" data-action="download">
              Tải APK
            </a>
            <button type="button" class="btn btn-secondary btn-sm" data-action="qr">Mã QR</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="edit">Sửa</button>
            <button type="button" class="btn btn-danger btn-sm" data-action="delete">Xóa</button>
          </div>
        </article>
      `;
    })
    .join('');

  els.apkList.querySelectorAll('[data-copy]').forEach((el) => {
    el.addEventListener('click', () => copyText(el.getAttribute('data-copy')));
  });

  els.apkList.querySelectorAll('[data-tag]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tag = el.getAttribute('data-tag');
      loadApks();
    });
  });

  els.apkList.querySelectorAll('.apk-card').forEach((card) => {
    const id = card.getAttribute('data-id');
    const item = state.items.find((x) => x.id === id);
    if (!item) return;

    card.querySelector('[data-action="pin"]').addEventListener('click', () => togglePin(item));
    card.querySelector('[data-action="qr"]').addEventListener('click', () => showQrModal(item));
    card.querySelector('[data-action="edit"]').addEventListener('click', () => showEditModal(item));
    card.querySelector('[data-action="delete"]').addEventListener('click', () => deleteApk(item));
    card.querySelector('[data-action="download"]').addEventListener('click', () => {
      setTimeout(loadApks, 800);
    });
  });
}

function setSelectedFile(file) {
  state.selectedFile = file;
  if (!file) {
    els.dropzonePrompt.classList.remove('hidden');
    els.dropzoneSelected.classList.add('hidden');
    els.apkFileInput.value = '';
    return;
  }
  els.selectedFileName.textContent = file.name;
  els.selectedFileSize.textContent = formatBytes(file.size);
  els.dropzonePrompt.classList.add('hidden');
  els.dropzoneSelected.classList.remove('hidden');
}

function resetUploadUi() {
  els.submitUploadBtn.disabled = false;
  els.uploadProgressWrap.classList.add('hidden');
  els.uploadProgressFill.style.width = '0%';
  els.uploadProgressText.textContent = '0%';
}

function finishUploadSuccess(item) {
  showToast(`Đã lưu "${item.appName}" vào kho APK!`);
  els.uploadForm.reset();
  document.getElementById('upCategory').value = 'Ứng dụng';
  setSelectedFile(null);
  closeModal('uploadModal');
  loadApks();
}

async function uploadApkDirect(file, metaFields) {
  els.uploadProgressText.textContent = 'Đang kết nối GitHub...';

  // Bước 1: Xin link upload từ server Render
  const targetRes = await fetch('/api/github-upload-target', { method: 'POST' });
  const target = await targetRes.json();
  if (!targetRes.ok) {
    throw new Error(target.error || 'Không lấy được quyền upload lên GitHub');
  }

  // Bước 2: Trình duyệt đẩy thẳng file .apk lên GitHub Releases
  const ext = file.name.toLowerCase().endsWith('.apk') ? '.apk' : '';
  const randomId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const storedFilename = `${randomId}${ext}`;
  const uploadEndpoint = `${target.uploadUrl}?name=${encodeURIComponent(storedFilename)}`;

  const asset = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadEndpoint);
    xhr.setRequestHeader('Authorization', `Bearer ${target.token}`);
    xhr.setRequestHeader('Accept', 'application/vnd.github+json');
    xhr.setRequestHeader('Content-Type', 'application/vnd.android.package-archive');

    xhr.upload.addEventListener('progress', (ev) => {
      if (ev.lengthComputable) {
        const pct = Math.round((ev.loaded / ev.total) * 100);
        els.uploadProgressFill.style.width = `${pct}%`;
        els.uploadProgressText.textContent = `${pct}%`;
      }
    });

    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('Phản hồi từ GitHub không hợp lệ'));
        }
      } else {
        reject(new Error(`GitHub báo lỗi (${xhr.status}): ${xhr.responseText}`));
      }
    });

    xhr.addEventListener('error', () => {
      reject(new Error('Lỗi kết nối mạng khi đẩy file lên GitHub'));
    });

    xhr.send(file);
  });

  // Bước 3: Gửi thông tin ứng dụng + link tải về cho Render lưu vào data/apks.json
  els.uploadProgressText.textContent = 'Đang lưu thông tin...';
  const regRes = await fetch('/api/apks/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...metaFields,
      originalFilename: file.name,
      storedFilename,
      downloadUrl: asset.browser_download_url,
      sizeBytes: file.size,
    }),
  });

  const regData = await regRes.json();
  if (!regRes.ok) {
    throw new Error(regData.error || 'Lỗi lưu thông tin ứng dụng vào hệ thống');
  }
  return regData;
}

function uploadApkLegacyLocal(file, metaFields) {
  const formData = new FormData();
  formData.append('apk', file);
  formData.append('appName', metaFields.appName);
  formData.append('category', metaFields.category);
  formData.append('packageName', metaFields.packageName);
  formData.append('versionName', metaFields.versionName);
  formData.append('versionCode', metaFields.versionCode);
  formData.append('tags', metaFields.tags);
  formData.append('notes', metaFields.notes);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/apks');

  xhr.upload.addEventListener('progress', (ev) => {
    if (ev.lengthComputable) {
      const pct = Math.round((ev.loaded / ev.total) * 100);
      els.uploadProgressFill.style.width = `${pct}%`;
      els.uploadProgressText.textContent = `${pct}%`;
    }
  });

  xhr.addEventListener('load', () => {
    resetUploadUi();
    let resp = {};
    try {
      resp = JSON.parse(xhr.responseText);
    } catch {
      // ignore
    }
    if (xhr.status >= 200 && xhr.status < 300) {
      finishUploadSuccess(resp.item);
    } else {
      showToast(resp.error || 'Upload thất bại', true);
    }
  });

  xhr.addEventListener('error', () => {
    resetUploadUi();
    showToast('Lỗi kết nối khi tải lên APK', true);
  });

  xhr.send(formData);
}

async function handleUploadSubmit(e) {
  e.preventDefault();
  const file = state.selectedFile;
  if (!file) {
    showToast('Vui lòng chọn file .apk trước', true);
    return;
  }

  const metaFields = {
    appName: document.getElementById('upAppName').value,
    category: document.getElementById('upCategory').value,
    packageName: document.getElementById('upPackage').value,
    versionName: document.getElementById('upVersionName').value,
    versionCode: document.getElementById('upVersionCode').value,
    tags: document.getElementById('upTags').value,
    notes: document.getElementById('upNotes').value,
  };

  els.uploadProgressWrap.classList.remove('hidden');
  els.uploadProgressFill.style.width = '0%';
  els.uploadProgressText.textContent = '0%';
  els.submitUploadBtn.disabled = true;

  // Nếu server bật GitHub Storage -> dùng Direct Upload (không tốn RAM Render)
  if (state.info && state.info.githubEnabled) {
    try {
      const resp = await uploadApkDirect(file, metaFields);
      resetUploadUi();
      finishUploadSuccess(resp.item);
    } catch (err) {
      resetUploadUi();
      showToast(err.message || 'Upload lên GitHub thất bại', true);
    }
    return;
  }

  // Fallback khi chạy máy local không dùng GitHub
  uploadApkLegacyLocal(file, metaFields);
}

async function togglePin(item) {
  try {
    const res = await fetch(`/api/apks/${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: !item.pinned }),
    });
    if (!res.ok) throw new Error();
    loadApks();
  } catch {
    showToast('Không thể cập nhật trạng thái ghim', true);
  }
}

function showEditModal(item) {
  document.getElementById('editId').value = item.id;
  document.getElementById('editAppName').value = item.appName || '';
  document.getElementById('editCategory').value = item.category || 'Ứng dụng';
  document.getElementById('editPackage').value = item.packageName || '';
  document.getElementById('editVersionName').value = item.versionName || '';
  document.getElementById('editVersionCode').value = item.versionCode ?? '';
  document.getElementById('editTags').value = (item.tags || []).join(', ');
  document.getElementById('editNotes').value = item.notes || '';
  document.getElementById('editPinned').checked = Boolean(item.pinned);
  openModal('editModal');
}

async function handleEditSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('editId').value;
  const payload = {
    appName: document.getElementById('editAppName').value,
    category: document.getElementById('editCategory').value,
    packageName: document.getElementById('editPackage').value,
    versionName: document.getElementById('editVersionName').value,
    versionCode: document.getElementById('editVersionCode').value,
    tags: document.getElementById('editTags').value,
    notes: document.getElementById('editNotes').value,
    pinned: document.getElementById('editPinned').checked,
  };

  try {
    const res = await fetch(`/api/apks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi cập nhật');
    showToast('Đã cập nhật thông tin APK');
    closeModal('editModal');
    loadApks();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deleteApk(item) {
  const ok = window.confirm(
    `Bạn có chắc muốn xóa "${item.appName}" (${item.originalFilename})?\nFile APK trên kho lưu trữ cũng sẽ bị xóa.`
  );
  if (!ok) return;

  try {
    const res = await fetch(`/api/apks/${encodeURIComponent(item.id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Không thể xóa file APK');
    showToast(`Đã xóa "${item.appName}"`);
    loadApks();
  } catch (err) {
    showToast(err.message, true);
  }
}

function showQrModal(item) {
  const baseUrl = els.lanSelect.value || window.location.origin;
  const downloadUrl = `${baseUrl}/api/apks/${item.id}/download`;
  els.qrAppTitle.textContent = `${item.appName}${item.versionName ? ` v${item.versionName}` : ''}`;
  els.qrUrlInput.value = downloadUrl;
  try {
    els.qrSvgContainer.innerHTML = window.ApkQr.renderSvg(downloadUrl, 220);
  } catch (err) {
    els.qrSvgContainer.textContent = err.message;
  }
  openModal('qrModal');
}

function bindEvents() {
  els.copyLanBtn.addEventListener('click', () => copyText(els.lanSelect.value, 'Đã sao chép link LAN'));
  els.copyQrUrlBtn.addEventListener('click', () => copyText(els.qrUrlInput.value, 'Đã sao chép link tải'));

  els.openUploadBtn.addEventListener('click', () => openModal('uploadModal'));
  els.emptyUploadBtn.addEventListener('click', () => openModal('uploadModal'));

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close')));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && backdrop.id !== 'loginModal') {
        backdrop.classList.add('hidden');
      }
    });
  });

  els.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: els.loginPassword.value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Đăng nhập thất bại');
      els.loginPassword.value = '';
      closeModal('loginModal');
      showToast('Đăng nhập thành công');
      await initApp();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.logoutBtn.addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    state.items = [];
    renderApkList();
    await initApp();
  });

  let searchTimer;
  els.searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = els.searchInput.value;
      loadApks();
    }, 180);
  });

  els.pinnedOnlyToggle.addEventListener('change', () => {
    state.pinnedOnly = els.pinnedOnlyToggle.checked;
    loadApks();
  });

  els.sortSelect.addEventListener('change', () => {
    state.sort = els.sortSelect.value;
    loadApks();
  });

  els.pickFileBtn.addEventListener('click', () => els.apkFileInput.click());
  els.changeFileBtn.addEventListener('click', () => els.apkFileInput.click());

  els.apkFileInput.addEventListener('change', () => {
    const f = els.apkFileInput.files && els.apkFileInput.files[0];
    if (f) setSelectedFile(f);
  });

  els.dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropzone.classList.add('dragover');
  });

  els.dropzone.addEventListener('dragleave', () => {
    els.dropzone.classList.remove('dragover');
  });

  els.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('dragover');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) setSelectedFile(f);
  });

  els.uploadForm.addEventListener('submit', handleUploadSubmit);
  els.editForm.addEventListener('submit', handleEditSubmit);
}

async function initApp() {
  const info = await loadServerInfo();
  if (!info || !info.authRequired || info.authenticated) {
    await loadApks();
  }
}

bindEvents();
initApp();
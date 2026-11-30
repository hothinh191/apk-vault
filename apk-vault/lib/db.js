const fs = require('node:fs');
const path = require('node:path');
const { syncDbFromGitHub, syncDbToGitHub } = require('./github');


function ensureDir(dir) {
  if (fs.existsSync(dir)) return;
  const parent = path.dirname(dir);
  if (parent && parent !== dir) ensureDir(parent);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
}

class ApkDatabase {
  /**
   * @param {string} dataDir
   */
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'apks.json');
    this.tmpPath = path.join(dataDir, 'apks.json.tmp');
    this.data = { version: 1, items: [] };
    this._syncQueue = Promise.resolve();
  }

  async init() {
    ensureDir(this.dataDir);
    await syncDbFromGitHub(this.dbPath);
    if (fs.existsSync(this.dbPath)) {
      try {
        const raw = fs.readFileSync(this.dbPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items)) {
          this.data = parsed;
        }
      } catch (err) {
        const backupPath = `${this.dbPath}.corrupt.${Date.now()}`;
        fs.copyFileSync(this.dbPath, backupPath);
        this.data = { version: 1, items: [] };
        this.save();
      }
    } else {
      this.save();
    }
  }

 save() {
  const payload = JSON.stringify(this.data, null, 2);
  fs.writeFileSync(this.tmpPath, payload, 'utf8');
  fs.renameSync(this.tmpPath, this.dbPath);

  this._syncQueue = this._syncQueue
    .then(() => syncDbToGitHub(this.dbPath))
    .catch((err) => {
      console.error('GitHub DB sync error:', err.message);
    });
}

async flush() {
  await this._syncQueue;
}

  /**
   * @param {{ q?: string, category?: string, tag?: string, sort?: string, pinnedOnly?: boolean }} [filters]
   */
  list(filters = {}) {
    let items = [...this.data.items];

    if (filters.category && filters.category !== 'all') {
      items = items.filter((item) => item.category === filters.category);
    }

    if (filters.tag) {
      const targetTag = filters.tag.toLowerCase();
      items = items.filter(
        (item) => Array.isArray(item.tags) && item.tags.some((t) => t.toLowerCase() === targetTag)
      );
    }

    if (filters.pinnedOnly) {
      items = items.filter((item) => Boolean(item.pinned));
    }

    if (filters.q) {
      const q = filters.q.trim().toLowerCase();
      if (q) {
        items = items.filter((item) => {
          const haystack = [
            item.appName,
            item.packageName,
            item.versionName,
            item.originalFilename,
            item.category,
            item.notes,
            item.sha256,
            ...(Array.isArray(item.tags) ? item.tags : []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        });
      }
    }

    const sortMode = filters.sort || 'newest';
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      switch (sortMode) {
        case 'oldest':
          return new Date(a.uploadedAt) - new Date(b.uploadedAt);
        case 'name':
          return (a.appName || '').localeCompare(b.appName || '', 'vi');
        case 'size':
          return (b.sizeBytes || 0) - (a.sizeBytes || 0);
        case 'downloads':
          return (b.downloadCount || 0) - (a.downloadCount || 0);
        case 'newest':
        default:
          return new Date(b.uploadedAt) - new Date(a.uploadedAt);
      }
    });

    return items;
  }

  getById(id) {
    return this.data.items.find((item) => item.id === id) || null;
  }

  create(item) {
    this.data.items.unshift(item);
    this.save();
    return item;
  }

  update(id, patch) {
    const idx = this.data.items.findIndex((item) => item.id === id);
    if (idx === -1) return null;

    const current = this.data.items[idx];
    const updated = {
      ...current,
      ...patch,
      id: current.id,
      updatedAt: new Date().toISOString(),
    };
    this.data.items[idx] = updated;
    this.save();
    return updated;
  }

  incrementDownload(id) {
    const idx = this.data.items.findIndex((item) => item.id === id);
    if (idx === -1) return null;
    this.data.items[idx].downloadCount = (this.data.items[idx].downloadCount || 0) + 1;
    this.data.items[idx].lastDownloadedAt = new Date().toISOString();
    this.save();
    return this.data.items[idx];
  }

  remove(id) {
    const idx = this.data.items.findIndex((item) => item.id === id);
    if (idx === -1) return null;
    const [removed] = this.data.items.splice(idx, 1);
    this.save();
    return removed;
  }

  getStats() {
    const items = this.data.items;
    const totalSize = items.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
    const totalDownloads = items.reduce((sum, item) => sum + (item.downloadCount || 0), 0);
    const uniquePackages = new Set(
      items.map((item) => item.packageName).filter((pkg) => pkg && pkg.trim())
    ).size;

    const categoryCounts = {};
    for (const item of items) {
      const cat = item.category || 'Khác';
      categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
    }

    return {
      totalFiles: items.length,
      totalSize,
      totalDownloads,
      uniquePackages,
      categoryCounts,
    };
  }
}

module.exports = { ApkDatabase };

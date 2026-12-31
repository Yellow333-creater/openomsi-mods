/**
 * 云端适配层：Supabase Free 实现（手机 PWA / 电脑 Electron 共用）
 *
 * - 未配置（supabase-config.js 为空）时：isReady() 为 false，所有云端方法抛出 CLOUD_NOT_CONFIGURED，
 *   界面以「本地模式」展示，不会伪造上传成功，也不会把模组数据静默写进 localStorage。
 * - 已配置时：使用 Supabase 的 Auth（邮箱密码登录）、PostgREST（mods / mod_versions / user_mods）
 *   与 Storage（mod-files 公开桶），全部走标准 REST 接口，不依赖额外 npm 包。
 *
 * 数据表与权限见 supabase/schema.sql。
 */
(function (global) {
  'use strict';

  const NOT_READY = 'CLOUD_NOT_READY';
  const NOT_CONFIGURED = 'CLOUD_NOT_CONFIGURED';
  const SESSION_KEY = 'omsi2mods.supabase.session';
  const BUCKET = 'mod-files';
  const MAX_FILE_MB = 50; // Supabase 免费版 Storage 默认单文件上限 50MB
  const MAX_COVER_MB = 3; // 封面图上限（建议压缩到 1MB 内）

  let cfg = null;
  let session = null;
  let listeners = [];
  let authListenerBound = false;

  function readConfig() {
    const c = global.__SUPABASE_CONFIG__ || {};
    const url = String(c.url || '').trim().replace(/\/+$/, '');
    const key = String(c.anonKey || '').trim();
    if (!/^https?:\/\//i.test(url)) return null;
    if (key.length < 20) return null;
    return { url: url, anonKey: key, ownerId: String(c.ownerId || '').trim() };
  }

  function storageGet(k) {
    try { return global.localStorage.getItem(k); } catch (e) { return null; }
  }
  function storageSet(k, v) {
    try { if (v == null) global.localStorage.removeItem(k); else global.localStorage.setItem(k, v); } catch (e) {}
  }

  function loadSession() {
    try { session = JSON.parse(storageGet(SESSION_KEY) || 'null'); } catch (e) { session = null; }
    if (session && !session.access_token) session = null;
  }
  function saveSession(s) {
    session = s || null;
    storageSet(SESSION_KEY, session ? JSON.stringify(session) : null);
    emitAuth();
  }
  function emitAuth() {
    const user = session ? session.user : null;
    listeners.forEach(function (cb) { try { cb(user); } catch (e) {} });
  }

  function notReady(code, msg) {
    const err = new Error(msg || '云服务尚未配置');
    err.code = code || NOT_READY;
    return err;
  }

  function httpError(status, payload, fallback) {
    const msg = (payload && (payload.msg || payload.message || payload.error_description || payload.error || payload.hint)) || '';
    const map = {
      400: '请求参数有误' + (msg ? '：' + msg : ''),
      401: '登录已过期，请重新登录',
      403: '没有权限执行该操作（请检查 RLS 策略与登录状态）',
      404: '云端资源不存在，请确认已执行 supabase/schema.sql',
      409: '数据已存在或版本冲突',
      413: '文件超过 Supabase 单文件上传上限',
      422: '数据校验失败' + (msg ? '：' + msg : ''),
      429: '请求过于频繁，请稍后再试'
    };
    const err = new Error(map[status] || (fallback || '云端请求失败') + (msg ? '（' + msg + '）' : '') + ' [HTTP ' + status + ']');
    err.status = status;
    err.code = (payload && payload.error_code) || (payload && payload.error) || 'HTTP_' + status;
    return err;
  }

  async function parseBody(res) {
    const text = await res.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return text; }
  }

  // 统一 REST 请求：自动带 apikey / Authorization，401 时用 refresh_token 续期一次
  async function rest(path, opts) {
    if (!cfg) throw notReady(NOT_CONFIGURED, '尚未配置 Supabase（请在 supabase-config.js 填入 URL 与 anonKey）');
    const o = opts || {};
    const headers = Object.assign({ apikey: cfg.anonKey, Accept: 'application/json' }, o.headers || {});
    if (session && session.access_token) headers.Authorization = 'Bearer ' + session.access_token;
    let body = o.body;
    if (o.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(o.json);
    }
    const res = await fetch(cfg.url + path, { method: o.method || 'GET', headers: headers, body: body });
    if (res.status === 401 && session && session.refresh_token && !o.noRetry) {
      const ok = await refreshSession();
      if (ok) return rest(path, Object.assign({}, o, { noRetry: true }));
    }
    if (!res.ok) {
      const payload = await parseBody(res);
      throw httpError(res.status, payload, o.fallback);
    }
    if (o.raw) return res;
    return parseBody(res);
  }

  async function refreshSession() {
    try {
      const res = await fetch(cfg.url + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      if (!res.ok) { saveSession(null); return false; }
      const data = await res.json();
      saveSession(normalizeSession(data));
      return true;
    } catch (e) { return false; }
  }

  function normalizeSession(data) {
    if (!data || !data.access_token) return null;
    const expiresIn = Number(data.expires_in || 3600);
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token || '',
      expires_at: Math.floor(Date.now() / 1000) + expiresIn,
      user: data.user || (session && session.user) || null
    };
  }

  async function ensureFresh() {
    if (!session) return;
    if (session.expires_at && session.expires_at - 60 < Math.floor(Date.now() / 1000) && session.refresh_token) {
      await refreshSession();
    }
  }

  /** 从粘贴内容中提取并精简出第一个有效 http(s) 链接；百度网盘自动补全提取码 */
  function cleanDownloadUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const m = s.match(/(?:https?:\/\/|www\.)[^\s<>"'`“”‘’（）()\[\]【】《》]+/i);
    if (!m) return s; // 兼容非 http 的自定义链接
    let u = m[0];
    const cjk = u.search(/[\u3400-\u9fff]/);
    if (cjk > 0) u = u.slice(0, cjk);
    u = u.replace(/[.,;:!?。，、；：！？&]+$/, '');
    if (/^www\./i.test(u)) u = 'https://' + u;
    try {
      const parsed = new URL(u);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.indexOf('.') > 0) {
        if (/^(pan|yun)\.baidu\.com$/i.test(parsed.hostname) && !parsed.searchParams.get('pwd')) {
          const code = (s.match(/(?:提取码|密码|提取密码)\s*[:：]?\s*([a-z0-9]{4})\b/i) || [])[1];
          if (code) u += (u.indexOf('?') < 0 ? '?pwd=' : '&pwd=') + code.toLowerCase();
        }
        return u;
      }
    } catch (e) { /* 保留原值 */ }
    return s;
  }

  function safeName(s) {
    // 保留中英文、数字与 . _ -，其余替换为下划线（用于存储路径与条目 id）
    let out = String(s || '');
    try { out = out.replace(/[^\p{L}\p{N}._-]+/gu, '_'); }
    catch (e) { out = out.replace(/[^\w.\-]+/g, '_'); }
    out = out.replace(/_+/g, '_').replace(/^[_.]+|[_.]+$/g, '');
    return out || 'file';
  }

  // Supabase Storage 的对象键只接受 ASCII 字母数字与 . _ - ，中文/空格/全角符号都会被拒（Invalid key）
  function asciiSafe(s) {
    let out = String(s || '');
    try { out = out.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
    out = out.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^[_.]+|[_.]+$/g, '');
    return out;
  }

  function shortHash(str) {
    let h = 5381;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) h = (((h << 5) + h) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  // 存储用文件名：纯 ASCII；原名含中文等非 ASCII 字符时追加短哈希，既合法又不易重名
  function storageFileName(name) {
    const raw = String(name || '');
    const m = /\.([A-Za-z0-9]{1,8})$/.exec(raw);
    const ext = m ? '.' + m[1].toLowerCase() : '';
    const base = m ? raw.slice(0, -m[0].length) : raw;
    const ascii = asciiSafe(base);
    if (!ascii) return 'file-' + shortHash(raw) + (ext || '.bin');
    if (/[^\x00-\x7F]/.test(base) || ascii !== base) return ascii + '-' + shortHash(raw) + ext;
    return ascii + ext;
  }

  // 存储目录名（模组 id / 版本号）：同样必须是 ASCII
  function storageSegment(s, fallback) {
    const raw = String(s || '');
    const ascii = asciiSafe(raw);
    if (ascii) return ascii;
    return fallback || ('x-' + shortHash(raw));
  }

  function publicUrl(path) {
    if (!path) return '';
    const encoded = String(path).split('/').map(encodeURIComponent).join('/');
    return cfg.url + '/storage/v1/object/public/' + BUCKET + '/' + encoded;
  }

  function rowToMod(row) {
    return {
      id: row.id,
      title: row.title,
      cat: row.cat,
      catLabel: row.cat_label || row.catLabel || '模组',
      author: row.author || '站长',
      authorId: row.author_id || '',
      version: row.version || 'v1.0',
      game: row.game || 'openOMSI',
      size: row.size || '',
      desc: row.desc || row['desc'] || '',
      deps: Array.isArray(row.deps) ? row.deps : [],
      downloadUrl: cleanDownloadUrl(row.download_url) || (row.file_path ? publicUrl(row.file_path) : ''),
      filePath: row.file_path || '',
      coverUrl: row.cover_path ? publicUrl(row.cover_path) : (row.cover_url || ''),
      coverPath: row.cover_path || '',
      install: row.install || '在 openOMSI 启动器 Mods 页 Choose archive 选中 ZIP，或放入 Mods 文件夹',
      downloads: row.downloads || 0,
      createdAt: row.created_at || '',
      fromCloud: true
    };
  }

  // 上传对象：先 POST 新建，已存在（409）则 PUT 覆盖
  async function uploadObject(path, file, onProgress) {
    const url = cfg.url + '/storage/v1/object/' + BUCKET + '/' + path.split('/').map(encodeURIComponent).join('/');
    const headers = {
      apikey: cfg.anonKey,
      Authorization: 'Bearer ' + (session ? session.access_token : cfg.anonKey),
      'Content-Type': file.type || 'application/zip',
      'x-upsert': 'true'
    };
    if (typeof onProgress === 'function') onProgress(0.1);
    const res = await fetch(url, { method: 'POST', headers: headers, body: file });
    if (typeof onProgress === 'function') onProgress(0.8);
    if (res.ok) { if (typeof onProgress === 'function') onProgress(1); return true; }
    if (res.status === 409) {
      const res2 = await fetch(url, { method: 'PUT', headers: headers, body: file });
      if (res2.ok) { if (typeof onProgress === 'function') onProgress(1); return true; }
      throw httpError(res2.status, await parseBody(res2), '上传文件失败');
    }
    throw httpError(res.status, await parseBody(res), '上传文件失败');
  }

  // 兼容传入 { url, anonKey } 或旧式 publicConfig
  function readConfigFrom(c) {
    const url = String((c && (c.url || c.endpoint)) || '').trim().replace(/\/+$/, '');
    const key = String((c && (c.anonKey || c.publishableKey)) || '').trim();
    if (!/^https?:\/\//i.test(url) || key.length < 20) return null;
    return { url: url, anonKey: key, ownerId: String((c && c.ownerId) || '').trim() };
  }

  const Cloud = {
    NOT_READY: NOT_READY,
    NOT_CONFIGURED: NOT_CONFIGURED,
    BUCKET: BUCKET,

    /** supabase-config.js 是否已填好 */
    configured: function () { return !!readConfig(); },

    /** 配置是否可用（已配置即可用，无需等待网络） */
    isReady: function () { return !!cfg; },

    /** 站长账号 uid（未配置时为空字符串） */
    ownerId: function () { return (cfg && cfg.ownerId) || ''; },

    /** 判断某用户是否为站长（只有站长可以删除模组） */
    isOwner: function (user) {
      return !!(cfg && cfg.ownerId && user && user.id && String(user.id) === cfg.ownerId);
    },

    /** 由入口页面调用一次，读取 supabase-config.js 的配置 */
    initialize: function (config) {
      cfg = config ? readConfigFrom(config) : readConfig();
      if (cfg) {
        loadSession();
        if (!authListenerBound && global.addEventListener) {
          authListenerBound = true;
          // 其它标签页登录/退出时同步
          global.addEventListener('storage', function (e) {
            if (e && e.key === SESSION_KEY) { loadSession(); emitAuth(); }
          });
        }
      }
      return !!cfg;
    },

    auth: {
      async signUp(email, password, displayName) {
        await ensureFresh();
        const data = await rest('/auth/v1/signup', {
          method: 'POST',
          json: { email: email, password: password, data: { display_name: displayName || String(email).split('@')[0] } }
        });
        const s = normalizeSession(data && data.session ? data.session : data);
        if (s) { saveSession(s); return { user: s.user, needsConfirm: false }; }
        return { user: (data && data.user) || (data && data.id ? data : null), needsConfirm: true };
      },
      async signIn(email, password) {
        await ensureFresh();
        const data = await rest('/auth/v1/token?grant_type=password', {
          method: 'POST',
          json: { email: email, password: password }
        });
        const s = normalizeSession(data);
        if (!s) throw new Error('登录失败：未返回会话');
        saveSession(s);
        return s.user;
      },
      async signOut() {
        if (session && session.access_token) {
          try {
            await rest('/auth/v1/logout', { method: 'POST', noRetry: true });
          } catch (e) { /* 本地会话仍要清掉 */ }
        }
        saveSession(null);
      },
      getUser() { return session ? session.user : null; },
      getSession() { return session; },
      onAuthChange(cb) {
        if (typeof cb === 'function') listeners.push(cb);
        return function () { listeners = listeners.filter(function (x) { return x !== cb; }); };
      }
    },

    mods: {
      /** 拉取公开模组库 */
      async list() {
        const rows = await rest('/rest/v1/mods?select=*&status=eq.published&order=created_at.desc&limit=200');
        return (Array.isArray(rows) ? rows : []).map(rowToMod);
      },

      /**
       * 发布/更新模组：可选上传 ZIP 到 Storage，再写入 mods 与 mod_versions
       * @param entry 上架条目（与 mods.json 字段一致）
       * @param file  可选 File/Blob（模组 ZIP）
       */
      async publish(entry, file, hooks) {
        if (!cfg) throw notReady(NOT_CONFIGURED, '尚未配置 Supabase');
        const user = session && session.user;
        if (!user || !user.id) throw notReady('LOGIN_REQUIRED', '请先登录后再发布模组');
        if (!entry || !entry.title) throw notReady('BAD_ENTRY', '请填写模组名称');
        const downloadUrl = cleanDownloadUrl(entry.downloadUrl);
        if (!file && !downloadUrl) throw notReady('BAD_ENTRY', '请选择模组 ZIP 文件，或填写外部下载链接');
        if (file && file.size > MAX_FILE_MB * 1024 * 1024) {
          throw notReady('TOO_LARGE', '文件超过 ' + MAX_FILE_MB + ' MB，请上传到蓝奏云 / GitHub Releases 后填写下载链接');
        }
        await ensureFresh();
        const id = safeName(entry.id || ('mod-' + Date.now().toString(36)));
        const version = String(entry.version || 'v1.0').trim();
        const authorName = (user.user_metadata && user.user_metadata.display_name) || (user.email ? user.email.split('@')[0] : '作者');

        let filePath = '';
        if (file) {
          const fileName = storageFileName(file.name || (id + '.zip'));
          filePath = user.id + '/' + storageSegment(id, 'mod') + '/' + storageSegment(version, 'v') + '/' + fileName;
          await uploadObject(filePath, file, hooks && hooks.onProgress);
        }

        // 可选封面图：存到 <uid>/<modId>/cover/，公开直链写进 mods.cover_path
        let coverPath = '';
        const coverFile = hooks && hooks.coverFile;
        if (coverFile) {
          if (!/^image\//i.test(coverFile.type || '')) throw notReady('BAD_COVER', '封面图必须是图片文件（JPG / PNG / WebP / GIF）');
          if (coverFile.size > MAX_COVER_MB * 1024 * 1024) throw notReady('COVER_TOO_LARGE', '封面图超过 ' + MAX_COVER_MB + ' MB，请压缩后再上传');
          coverPath = user.id + '/' + storageSegment(id, 'mod') + '/cover/' + storageFileName(coverFile.name || 'cover.jpg');
          await uploadObject(coverPath, coverFile, hooks && hooks.onCoverProgress);
        }

        const row = {
          id: id,
          title: entry.title,
          cat: entry.cat || 'vehicle',
          cat_label: entry.catLabel || '模组',
          author: authorName,
          author_id: user.id,
          version: version,
          game: entry.game || 'openOMSI',
          size: entry.size || (file ? (file.size / 1024 / 1024).toFixed(1) + ' MB' : ''),
          desc: entry.desc || '',
          deps: Array.isArray(entry.deps) ? entry.deps : [],
          download_url: downloadUrl,
          file_path: filePath,
          install: entry.install || '在 openOMSI 启动器 Mods 页 Choose archive 选中 ZIP，或放入 Mods 文件夹',
          status: 'published'
        };
        // 没传新封面时不写 cover_path，避免覆盖已有封面
        if (coverPath) row.cover_path = coverPath;

        try {
          await rest('/rest/v1/mods?on_conflict=id', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
            json: row,
            fallback: '保存模组信息失败'
          });

          await rest('/rest/v1/mod_versions?on_conflict=mod_id,version', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
            json: {
              mod_id: id,
              version: version,
              file_path: filePath,
              download_url: downloadUrl,
              size: row.size,
              changelog: entry.changelog || ''
            },
            fallback: '保存版本记录失败'
          });
        } catch (dbErr) {
          // 数据库写入失败（如未执行 schema.sql 升级）：回滚本次已上传的 ZIP / 封面，避免 Storage 留下孤儿文件
          const uploaded = [filePath, coverPath].filter(Boolean);
          if (uploaded.length) {
            try { await rest('/storage/v1/object/' + BUCKET, { method: 'DELETE', json: { prefixes: uploaded } }); } catch (e) {}
          }
          throw dbErr;
        }

        return rowToMod(Object.assign({}, row, { downloads: 0 }));
      },

      /** 记录当前用户已安装的模组版本 */
      async markInstalled(modId, version) {
        const user = session && session.user;
        if (!user || !user.id) throw notReady('LOGIN_REQUIRED', '请先登录');
        if (!modId || !version) throw notReady('BAD_ENTRY', '缺少模组或版本号');
        await ensureFresh();
        await rest('/rest/v1/user_mods?on_conflict=user_id,mod_id', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          json: { user_id: user.id, mod_id: modId, installed_version: version, installed_at: new Date().toISOString() },
          fallback: '保存安装记录失败'
        });
        return true;
      },

      /** 当前用户已装模组列表（含云端最新版本） */
      async getInstalled() {
        const user = session && session.user;
        if (!user || !user.id) return [];
        await ensureFresh();
        const rows = await rest('/rest/v1/user_mods?select=mod_id,installed_version,installed_at,mods(id,title,version,cat,cat_label,author,size,download_url,file_path,status)&user_id=eq.' + encodeURIComponent(user.id) + '&order=installed_at.desc');
        return (Array.isArray(rows) ? rows : []).map(function (r) {
          const m = r.mods || {};
          return {
            modId: r.mod_id,
            installedVersion: r.installed_version,
            installedAt: r.installed_at,
            title: m.title || r.mod_id,
            latestVersion: m.version || '',
            cat: m.cat || '',
            catLabel: m.cat_label || '模组',
            author: m.author || '',
            downloadUrl: cleanDownloadUrl(m.download_url) || (m.file_path ? publicUrl(m.file_path) : '')
          };
        });
      },

      /** 比对已装版本与云端最新版本，返回可覆盖升级的模组 */
      async checkUpdates() {
        const installed = await Cloud.mods.getInstalled();
        return installed.filter(function (it) {
          return it.latestVersion && Cloud.compareVersion(it.latestVersion, it.installedVersion) > 0;
        });
      },

      /** 删除模组（仅站长）：先删 Storage 里的 ZIP/封面，再删数据库行（级联版本与已装记录） */
      async remove(modId) {
        const user = session && session.user;
        if (!user || !user.id) throw notReady('LOGIN_REQUIRED', '请先登录');
        if (!Cloud.isOwner(user)) throw notReady('FORBIDDEN', '只有站长可以删除模组');
        if (!modId) throw notReady('BAD_ENTRY', '缺少模组 id');
        await ensureFresh();
        const enc = encodeURIComponent(modId);
        const rows = await rest('/rest/v1/mods?id=eq.' + enc + '&select=*');
        const m = Array.isArray(rows) ? rows[0] : null;
        if (!m) return true;
        const vers = await rest('/rest/v1/mod_versions?mod_id=eq.' + enc + '&select=file_path');
        const paths = [m.file_path, m.cover_path].concat((Array.isArray(vers) ? vers : []).map(function (v) { return v.file_path; })).filter(Boolean);
        // 先按具体文件删，再补一刀整个 <作者uid>/<modId>/ 目录（含历史版本与封面）
        const prefixes = paths.slice();
        if (m.author_id) prefixes.push(m.author_id + '/' + storageSegment(modId, 'mod') + '/');
        try {
          await rest('/storage/v1/object/' + BUCKET, { method: 'DELETE', json: { prefixes: prefixes } });
        } catch (e) { /* 文件删除失败不阻塞数据库清理 */ }
        await rest('/rest/v1/mods?id=eq.' + enc, { method: 'DELETE' });
        return true;
      },

      /** 下载计数 +1（失败不影响下载） */
      async incrementDownload(modId) {
        if (!cfg || !modId) return;
        try {
          await rest('/rest/v1/rpc/increment_mod_downloads', { method: 'POST', json: { p_mod_id: modId }, noRetry: true });
        } catch (e) { /* 忽略计数失败 */ }
      },

      publicUrl: publicUrl
    },

    /** 版本比较：0.3.66 > 0.3.64，v1.10 > v1.9 */
    compareVersion: function (a, b) {
      const norm = function (v) { return String(v || '').replace(/^v/i, '').split(/[.\-+]/).map(function (x) { return parseInt(x, 10) || 0; }); };
      const x = norm(a), y = norm(b), n = Math.max(x.length, y.length);
      for (let i = 0; i < n; i++) {
        const d = (x[i] || 0) - (y[i] || 0);
        if (d !== 0) return d > 0 ? 1 : -1;
      }
      return 0;
    }
  };

  global.OMSIModsCloud = Cloud;
})(window);

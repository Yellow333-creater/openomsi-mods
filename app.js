(function () {
  'use strict';

  const CAT_LABELS = {
    map: '地图', vehicle: '车辆', scenery: '景物',
    spline: '样条', repaint: '涂装', tool: '工具'
  };
  const OPENOMSI_INSTALL = '在 openOMSI 启动器 Mods 页 Choose archive 选中 ZIP，或放入 Mods 文件夹';

  let MODS = [];
  let deepLinkHandled = false;
  let currentZip = null;
  let currentCover = null;
  let currentCoverUrl = '';
  let currentReport = null;
  let lastEntry = null;
  const state = { cat: 'all', query: '', sort: 'new' };

  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3600);
  }

  /** 从玩家粘贴的整段文字中找出并精简出第一个有效 http(s) 链接；百度网盘自动补全提取码 */
  function extractCleanUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return { url: '', changed: false, count: 0 };
    const matches = s.match(/(?:https?:\/\/|www\.)[^\s<>"'`“”‘’（）()\[\]【】《》]+/gi) || [];
    const found = [];
    matches.forEach(function (m) {
      let u = m;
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
          if (found.indexOf(u) < 0) found.push(u);
        }
      } catch (e) { /* 忽略无效片段 */ }
    });
    const url = found[0] || '';
    return { url: url, changed: url !== s, count: found.length };
  }

  /** 展示/点击链接时始终用精简后的地址，兼容数据库里的历史脏数据 */
  function downloadHref(raw) {
    return extractCleanUrl(raw).url || '';
  }

  /** 实时显示精简后的链接，失焦时自动回填输入框 */
  function bindUrlCleaner() {
    const input = $('#modUrl');
    const box = $('#urlCleanBox');
    if (!input || !box) return { refresh: function () { return null; }, extract: extractCleanUrl };
    const badge = $('#urlCleanBadge');
    const text = $('#urlCleanText');
    const apply = $('#urlCleanApplyBtn');
    const test = $('#urlCleanTestLink');
    const note = $('#urlCleanNote');

    function refresh() {
      const r = extractCleanUrl(input.value);
      if (!r.url) { box.hidden = true; return r; }
      box.hidden = false;
      text.textContent = r.url;
      test.href = r.url;
      badge.textContent = r.changed ? '已自动识别' : '链接有效';
      badge.className = 'badge ' + (r.changed ? 'badge-info' : 'badge-ok');
      apply.hidden = !r.changed;
      if (note) {
        note.hidden = !r.changed;
        note.textContent = r.changed
          ? (r.count > 1 ? '检测到 ' + r.count + ' 个链接，已自动取第一个并去除多余文字。' : '已从粘贴内容中自动提取链接，去除了多余文字。')
          : '';
      }
      return r;
    }

    input.addEventListener('input', refresh);
    input.addEventListener('blur', function () {
      const r = refresh();
      if (r.changed && r.url) { input.value = r.url; refresh(); }
    });
    apply.addEventListener('click', function () {
      const r = refresh();
      if (r.url) { input.value = r.url; refresh(); toast('已采用精简链接'); }
    });
    return { refresh: refresh, extract: extractCleanUrl };
  }
  let urlCleaner = null;

  function navigate(view) {
    $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + view); });
    $$('.main-nav a, .mobile-tabs a').forEach(function (a) { a.classList.toggle('active', a.dataset.nav === view); });
    $('#mainNav').classList.remove('open');
    $('#menuToggle').setAttribute('aria-expanded', 'false');
    if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  let CLOUD_ONLINE = false;

  function cloud() { return window.OMSIModsCloud || null; }
  function cloudReady() { const c = cloud(); return !!(c && c.isReady()); }
  function ownerId() { const c = cloud(); return (c && c.ownerId && c.ownerId()) || ''; }
  function isOwnerUser(user) { const c = cloud(); return !!(c && c.isOwner && c.isOwner(user)); }
  function isOwnerAuthor(m) { const oid = ownerId(); return !!(oid && m && m.authorId && m.authorId === oid); }

  async function loadMods() {
    let staticMods = [];
    let staticError = false;
    try {
      const res = await fetch('./mods.json', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      staticMods = Array.isArray(data.mods) ? data.mods : [];
    } catch (e) {
      staticError = true;
    }

    let cloudMods = [];
    let cloudError = '';
    let cloudOk = false;
    const C = cloud();
    if (cloudReady()) {
      try {
        cloudMods = await C.mods.list();
        CLOUD_ONLINE = true;
        cloudOk = true;
      } catch (e) {
        CLOUD_ONLINE = false;
        cloudError = e.message || '云端读取失败';
      }
    }

    if (cloudOk) MODS = cloudMods;
    else MODS = staticMods;

    if (staticError && !MODS.length && !cloudOk) {
      MODS = [];
      $('#modsCount').textContent = '清单读取失败';
      $('#modsIntro').textContent = '无法读取模组清单。通过本地预览或发布后的链接打开即可正常加载模组清单。';
      return;
    }
    $('#modsCount').textContent = MODS.length ? (MODS.length + ' 个已上架') : '暂无模组';
    if (cloudOk && MODS.length) {
      $('#modsIntro').textContent = '来自云端模组库（Supabase），登录后可直接上传 ZIP 并上架，玩家端立即看到。';
    } else if (cloudOk) {
      $('#modsIntro').textContent = '云端模组库已连接，暂时还没有模组。登录后到「上架模组」上传 ZIP，即可发布第一个模组。';
    } else if (cloudError) {
      $('#modsIntro').textContent = '云端读取失败（' + cloudError + '），已回退到本地 mods.json 清单。';
    } else if (MODS.length) {
      $('#modsIntro').textContent = '由站长审核上架，下载使用蓝奏云等免费直链。';
    } else {
      $('#modsIntro').textContent = '还没有模组。';
    }
    renderMods();
    if (!deepLinkHandled) {
      deepLinkHandled = true;
      try {
        const mid = new URLSearchParams(location.search).get('mod');
        if (mid && MODS.some(function (x) { return x.id === mid; })) {
          navigate('home');
          openDetail(mid);
        }
      } catch (e) { /* 忽略 URL 解析异常 */ }
    }
  }

  function renderMods() {
    let list = MODS.filter(function (m) {
      const matchCat = state.cat === 'all' || m.cat === state.cat;
      const q = state.query.trim().toLowerCase();
      const hay = [m.title, m.author, m.desc, (m.deps || []).join(' '), m.version].join(' ').toLowerCase();
      return matchCat && (!q || hay.includes(q));
    });
    if (state.sort === 'name') list = list.slice().sort(function (a, b) { return a.title.localeCompare(b.title, 'zh-CN'); });
    if (state.sort === 'downloads') list = list.slice().sort(function (a, b) { return (b.downloads || 0) - (a.downloads || 0); });

    $('#modGrid').innerHTML = list.map(function (m) {
      const catLabel = m.catLabel || CAT_LABELS[m.cat] || '模组';
      const badge = downloadHref(m.downloadUrl) ? '可下载' : '待补链接';
      const footLeft = m.downloads ? (m.author + ' · ' + Number(m.downloads).toLocaleString('zh-CN') + ' 次') : (m.author || '站长');
      const thumb = m.coverUrl
        ? '<div class="mod-thumb has-cover ' + esc(m.cat) + '"><img src="' + esc(m.coverUrl) + '" alt="' + esc(m.title) + ' 封面" loading="lazy"><span class="sample-tag">' + esc(badge) + '</span></div>'
        : '<div class="mod-thumb ' + esc(m.cat) + '"><span class="sample-tag">' + esc(badge) + '</span>' + esc(catLabel.slice(0, 2)) + '</div>';
      const ownerTag = isOwnerAuthor(m) ? ' <span class="owner-tag">站长</span>' : '';
      return '<article class="mod-card">' +
        thumb +
        '<div class="mod-body">' +
          '<div class="mod-meta"><span>' + esc(catLabel) + '</span><span>·</span><span>' + esc(m.version || '-') + '</span><span>·</span><span>' + esc(m.size || '-') + '</span></div>' +
          '<h3 class="mod-title">' + esc(m.title) + '</h3>' +
          '<p class="mod-desc">' + esc(m.desc || '') + '</p>' +
          '<div class="mod-tags">' + (m.deps || []).slice(0, 2).map(function (d) { return '<span>' + esc(d) + '</span>'; }).join('') + '</div>' +
        '</div>' +
        '<div class="mod-foot"><span>' + esc(footLeft) + ownerTag + '</span><a href="#" data-detail="' + esc(m.id) + '">查看详情</a></div>' +
      '</article>';
    }).join('');
    const empty = $('#emptyState');
    if (empty) {
      empty.textContent = MODS.length ? '没有匹配的模组，换个关键词或分类试试。' : '还没有模组。登录后到「上架模组」发布第一个吧。';
      empty.hidden = list.length > 0;
    }
  }

  function openDetail(id) {
    const m = MODS.find(function (x) { return x.id === id; });
    if (!m) return;
    const catLabel = m.catLabel || CAT_LABELS[m.cat] || '模组';
    const badge = '<span class="badge badge-ok">已上架</span>' + (isOwnerAuthor(m) ? ' <span class="badge badge-owner">站长发布</span>' : '');
    const cleanLink = downloadHref(m.downloadUrl);
    const downloadBtn = cleanLink
      ? '<a class="btn btn-primary" href="' + esc(cleanLink) + '" target="_blank" rel="noopener" data-dl="' + esc(m.id) + '">下载 ZIP</a>'
      : '<button class="btn btn-primary" disabled>下载链接待补</button>';
    const installedBtn = (m.fromCloud && cloudReady())
      ? '<button type="button" class="btn btn-outline" data-installed="' + esc(m.id) + '" data-version="' + esc(m.version || '') + '">标记为已装</button>'
      : '';
    const me = (m.fromCloud && cloudReady() && cloud().auth.getUser()) || null;
    const deleteBtn = (me && isOwnerUser(me))
      ? '<button type="button" class="btn btn-danger" data-delete-mod="' + esc(m.id) + '" data-title="' + esc(m.title) + '">删除此模组</button>'
      : '';

    const cover = m.coverUrl
      ? '<div class="detail-cover"><img src="' + esc(m.coverUrl) + '" alt="' + esc(m.title) + ' 封面"></div>'
      : '';
    $('#modalBody').innerHTML = badge +
      '<h2 style="margin-top:10px">' + esc(m.title) + '</h2>' +
      cover +
      '<p class="muted">' + esc(catLabel) + ' · ' + esc(m.version || '-') + ' · 适用 ' + esc(m.game || 'openOMSI') + ' · ' + esc(m.size || '-') + ' · 作者 ' + esc(m.author || '站长') + (isOwnerAuthor(m) ? ' <span class="owner-tag">站长</span>' : '') + '</p>' +
      '<p>' + esc(m.desc || '') + '</p>' +
      '<h3 style="font-size:14px;margin:18px 0 8px">前置依赖</h3>' +
      '<ul class="doc-list">' + ((m.deps && m.deps.length) ? m.deps.map(function (d) { return '<li>' + esc(d) + '</li>'; }).join('') : '<li>无额外前置</li>') + '</ul>' +
      '<h3 style="font-size:14px;margin:18px 0 8px">openOMSI 安装方式</h3>' +
      '<p><code>' + esc(m.install || OPENOMSI_INSTALL) + '</code></p>' +
      '<div class="form-actions" style="margin-top:20px">' + downloadBtn + installedBtn + deleteBtn + '<button class="btn btn-outline" data-close-modal>关闭</button></div>';
    $('#modalBackdrop').hidden = false;
  }

  function closeModal() { $('#modalBackdrop').hidden = true; }

  function renderReport(r, mount) {
    const dirRows = r.dirs.map(function (d) {
      return '<li><code>' + esc(d.name) + '/</code><span>' + esc(d.target) + ' · ' + d.count + ' 个文件</span></li>';
    }).join('');
    const issueRows = r.issues.map(function (i) {
      return '<li class="' + (i.level === 'ok' ? 'ok' : i.level === 'danger' ? 'danger' : '') + '">' + esc(i.text) + '</li>';
    }).join('');
    const metaLine = r.metadata
      ? '<p class="muted">global.cfg：' + esc(r.metadata.path) + ' · 编码 ' + esc(r.metadata.encoding) +
        (r.metadata.name ? ' · 名称 ' + esc(r.metadata.name) : '') +
        (r.metadata.version ? ' · 版本 ' + esc(r.metadata.version) : '') +
        (r.tileCount ? ' · ' + r.tileCount + ' 条地图瓦片' : '') + '</p>'
      : '<p class="muted">未检测到 global.cfg（非地图类模组可忽略）。</p>';

    mount.innerHTML =
      '<div class="stat-row">' +
        '<div class="stat"><b>' + esc(r.sizeMB) + ' MB</b><span>解压后大小</span></div>' +
        '<div class="stat"><b>' + r.fileCount + '</b><span>文件总数</span></div>' +
        '<div class="stat"><b>' + r.dirs.filter(function (d) { return d.known; }).length + '</b><span>识别目录</span></div>' +
        '<div class="stat"><b>' + r.issues.filter(function (i) { return i.level !== 'ok'; }).length + '</b><span>风险提示</span></div>' +
      '</div>' +
      metaLine +
      '<div class="report-block"><h4>目录映射</h4><ul class="dir-list">' + (dirRows || '<li>未识别到标准目录；openOMSI 启动器会尝试自动归类</li>') + '</ul></div>' +
      '<div class="report-block"><h4>体检结果</h4><ul class="issue-list">' + issueRows + '</ul></div>' +
      '<div class="report-block"><h4>openOMSI 安装提示</h4><p class="muted">此 ZIP 可直接使用，无需手动解压合并：在启动器 Mods 页选 <code>Choose archive</code>，或复制到 <code>Mods</code> 文件夹即可自动安装。</p></div>' +
      '<div class="report-block"><h4>主要文件类型</h4><p class="muted">' + r.topExts.map(function (e) { return '.' + esc(e) + ' × ' + r.extCounts[e]; }).join(' · ') + '</p></div>' +
      (r.refs.length ? '<div class="report-block"><h4>扫描到的内部引用（可能涉及外部对象包）</h4><ul class="dep-list">' +
        r.refs.slice(0, 12).map(function (ref) { return '<li><code>' + esc(ref) + '</code></li>'; }).join('') + '</ul>' +
        (r.refs.length > 12 ? '<p class="muted">另有 ' + (r.refs.length - 12) + ' 条引用已省略</p>' : '') + '</div>' : '');
  }

  async function handleZip(file, mount, badge) {
    if (!file) return null;
    if (!/\.zip$/i.test(file.name)) { toast('本地体检目前只支持 .zip；.7z / .rar 模组仍可直接上架给 openOMSI 使用'); return null; }
    mount.hidden = false;
    mount.innerHTML = '<p class="muted">正在本地解析 ' + esc(file.name) + ' …</p>';
    try {
      const report = await window.OmsiAnalyzer.analyzeZip(file);
      if (badge) badge.textContent = file.name;
      renderReport(report, mount);
      return report;
    } catch (err) {
      mount.innerHTML = '<ul class="issue-list"><li class="danger">' + esc(err.message) + '</li></ul>';
      return null;
    }
  }

  function bindDropzone(zone, input, onFile) {
    ['dragenter', 'dragover'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.add('dragover'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.remove('dragover'); });
    });
    zone.addEventListener('drop', function (e) {
      if (e.dataTransfer.files && e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
    });
    input.addEventListener('change', function () {
      if (input.files && input.files[0]) onFile(input.files[0]);
    });
  }

  function buildEntry() {
    const title = $('#modTitle').value.trim();
    if (!title) { toast('请填写模组名称'); return null; }
    if (!$('#licenseCheck').checked) { toast('请先确认发布授权与版权声明'); return null; }
    const cat = $('#modCat').value;
    const deps = $('#modDeps').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    const rawUrl = $('#modUrl').value.trim();
    const clean = extractCleanUrl(rawUrl);
    if (rawUrl && !clean.url) { toast('下载链接无效，请粘贴完整的 http(s) 链接'); return null; }
    let downloadUrl = clean.url;
    let desc = $('#modDesc').value.trim();
    if (downloadUrl) {
      let isPan = false;
      try { isPan = /^(pan|yun)\.baidu\.com$/i.test(new URL(downloadUrl).hostname); } catch (e) {}
      if (isPan && downloadUrl.indexOf('pwd=') < 0) {
        const code = desc.match(/(?:提取码|密码)\s*[:：]?\s*([a-z0-9]{4})\b/i);
        if (code) {
          downloadUrl += (downloadUrl.indexOf('?') < 0 ? '?pwd=' : '&pwd=') + code[1].toLowerCase();
          desc = desc.replace(code[0], '').replace(/^[\s，,。.·\-]+|[\s，,。.·\-]+$/g, '');
          $('#modUrl').value = downloadUrl;
          if (urlCleaner) urlCleaner.refresh();
        }
      }
    }
    return {
      id: 'mod-' + Date.now().toString(36),
      sample: false,
      title: title,
      cat: cat,
      catLabel: CAT_LABELS[cat] || '模组',
      author: '站长',
      version: $('#modVersion').value.trim() || 'v1.0',
      game: 'openOMSI',
      size: $('#modSize').value.trim() || (currentReport ? currentReport.sizeMB + ' MB' : ''),
      downloads: 0,
      desc: desc,
      deps: deps,
      downloadUrl: downloadUrl,
      install: OPENOMSI_INSTALL
    };
  }

  // ===== 云端（Supabase）状态、登录、发布与更新 =====
  function setCloudBadges() {
    const ready = cloudReady();
    const badge = $('#cloudBadge');
    const pill = $('#cloudStatePill');
    if (badge) {
      badge.textContent = ready ? '云端已连接' : '本地模式';
      badge.className = 'badge ' + (ready ? 'badge-ok' : 'badge-info');
      badge.title = ready ? '已接入 Supabase 云端模组库' : '尚未接入云端，当前使用静态 mods.json';
    }
    if (pill) {
      pill.textContent = ready ? '云端已接入（Supabase）' : '本地模式 · 未接入云端';
      pill.className = 'badge ' + (ready ? 'badge-ok' : 'badge-warn');
    }
  }

  function updateCloudButtons() {
    const ready = cloudReady();
    const user = ready ? cloud().auth.getUser() : null;
    const btn = $('#meLoginBtn');
    if (btn) {
      btn.disabled = !ready;
      btn.textContent = user ? '退出登录' : '登录 / 注册';
    }
    const upd = $('#meCheckUpdates');
    if (upd) upd.disabled = !ready || !user;
    const callout = $('#uploadLoginCallout');
    if (callout) callout.hidden = !ready || !!user;
    const hint = $('#meCloudHint');
    if (hint) {
      hint.textContent = !ready
        ? '当前是本地模式：在 supabase-config.js 填入 Supabase 项目 URL 与 anon key，并执行 supabase/schema.sql 后，这里会启用登录、已装模组与覆盖更新。'
        : (user ? '已登录：在模组详情里点「标记为已装」，之后点「检查更新」即可看到可覆盖升级的模组。' : '已接入 Supabase：登录后可记录已装模组并接收覆盖更新提示。');
    }
  }

  function setAccountUI(user) {
    const title = $('#meAccountTitle');
    const sub = $('#meAccountSub');
    const avatar = document.querySelector('.me-account .avatar');
    const ownerBadge = $('#meOwnerBadge');
    const owner = isOwnerUser(user);
    if (ownerBadge) ownerBadge.hidden = !owner;
    if (user) {
      const name = (user.user_metadata && user.user_metadata.display_name) || user.email || '已登录';
      if (title) title.textContent = name;
      if (sub) sub.textContent = '已登录 · ' + (user.email || '') + (owner ? ' · 站长（可发布与删除模组）' : ' · 可发布模组、同步已装版本');
      if (avatar) avatar.textContent = String(name).slice(0, 1).toUpperCase();
    } else {
      if (title) title.textContent = '未登录';
      if (sub) sub.textContent = '登录后可上传模组、同步已装版本并接收更新提醒';
      if (avatar) avatar.textContent = '?';
    }
    const hb = $('#headerAuthBtn');
    if (hb) {
      if (user) {
        const name = (user.user_metadata && user.user_metadata.display_name) || user.email || '已登录';
        hb.textContent = '👤 ' + name + (owner ? ' · 站长' : '');
        hb.title = '已登录（' + (user.email || '') + '），点击查看我的模组';
        hb.classList.add('is-in');
        hb.disabled = false;
      } else {
        hb.textContent = '登录 / 注册';
        hb.title = cloudReady() ? '登录后上传、发布模组并同步已装版本' : '云端未连接';
        hb.classList.remove('is-in');
        hb.disabled = !cloudReady();
      }
    }
    updateCloudButtons();
    if (user) loadInstalled(); else renderInstalled(null);
  }

  let authMode = 'signin';
  function openAuthModal(mode) {
    const C = cloud();
    if (!C || !C.isReady()) { toast('尚未接入云端：请先在 supabase-config.js 填入 Supabase 配置'); return; }
    authMode = mode === 'signup' ? 'signup' : 'signin';
    const isUp = authMode === 'signup';
    $('#modalBody').innerHTML =
      '<span class="badge badge-info">Supabase 账号</span>' +
      '<h2 style="margin-top:10px">' + (isUp ? '注册账号' : '登录') + '</h2>' +
      '<p class="muted">' + (isUp ? '使用邮箱注册；若项目开启了邮箱确认，需要先到邮箱点确认链接。' : '使用邮箱和密码登录。') + '</p>' +
      '<form id="authForm" autocomplete="on">' +
        (isUp ? '<div class="field"><label class="field-label" for="authName">昵称（可选）</label><input id="authName" type="text" maxlength="24" placeholder="显示为模组作者"></div>' : '') +
        '<div class="field"><label class="field-label" for="authEmail">邮箱</label><input id="authEmail" type="email" required placeholder="you@example.com"></div>' +
        '<div class="field"><label class="field-label" for="authPassword">密码</label><input id="authPassword" type="password" required minlength="6" placeholder="至少 6 位"></div>' +
        '<div class="form-actions" style="margin-top:14px">' +
          '<button type="submit" class="btn btn-primary" id="authSubmit">' + (isUp ? '注册' : '登录') + '</button>' +
          '<button type="button" class="btn btn-outline" id="authSwitch">' + (isUp ? '已有账号？去登录' : '没有账号？去注册') + '</button>' +
        '</div>' +
        '<p class="form-hint" id="authHint"></p>' +
      '</form>';
    $('#modalBackdrop').hidden = false;
    $('#authSwitch').onclick = function () { openAuthModal(isUp ? 'signin' : 'signup'); };
    $('#authForm').onsubmit = async function (e) {
      e.preventDefault();
      const email = $('#authEmail').value.trim();
      const pwd = $('#authPassword').value;
      const hint = $('#authHint');
      const btn = $('#authSubmit');
      btn.disabled = true; hint.textContent = '正在提交…';
      try {
        if (authMode === 'signup') {
          const nick = $('#authName') ? $('#authName').value.trim() : '';
          const r = await C.auth.signUp(email, pwd, nick);
          if (r && r.needsConfirm) { hint.textContent = '注册成功，请到邮箱点击确认链接后再登录。'; btn.disabled = false; return; }
          toast('注册并登录成功');
        } else {
          await C.auth.signIn(email, pwd);
          toast('登录成功');
        }
        closeModal();
      } catch (err) {
        hint.textContent = '失败：' + (err && err.message ? err.message : '请稍后重试');
        btn.disabled = false;
      }
    };
  }

  function renderInstalled(list) {
    const box = $('#meInstalledList');
    if (!box) return;
    if (!list) { box.innerHTML = ''; return; }
    if (!list.length) { box.innerHTML = '<p class="muted">还没有已装记录：到模组库打开一个云端模组，点「标记为已装」。</p>'; return; }
    box.innerHTML = list.map(function (it) {
      const hasNew = it.latestVersion && cloud().compareVersion(it.latestVersion, it.installedVersion) > 0;
      return '<div class="me-item">' +
        '<div><strong>' + esc(it.title) + '</strong><div class="muted" style="font-size:12px">已装 ' + esc(it.installedVersion) + (it.latestVersion ? ' · 最新 ' + esc(it.latestVersion) : '') + (it.author ? ' · ' + esc(it.author) : '') + '</div></div>' +
        (hasNew
          ? '<button type="button" class="btn btn-primary btn-sm" data-update="' + esc(it.modId) + '" data-title="' + esc(it.title) + '" data-installed-ver="' + esc(it.installedVersion) + '" data-latest="' + esc(it.latestVersion) + '" data-url="' + esc(downloadHref(it.downloadUrl) || '#') + '">覆盖更新</button>'
          : '<span class="badge badge-ok">已是最新</span>') +
      '</div>';
    }).join('');
  }

  async function loadInstalled() {
    const C = cloud();
    if (!C || !C.isReady() || !C.auth.getUser()) { renderInstalled(null); return; }
    try { renderInstalled(await C.mods.getInstalled()); }
    catch (e) { toast('读取已装模组失败：' + e.message); }
  }

  async function runCheckUpdates() {
    const C = cloud();
    if (!C || !C.isReady()) { toast('尚未接入云端'); return; }
    if (!C.auth.getUser()) { openAuthModal('signin'); return; }
    const btn = $('#meCheckUpdates');
    btn.disabled = true;
    try {
      const installed = await C.mods.getInstalled();
      renderInstalled(installed);
      const updates = installed.filter(function (it) { return it.latestVersion && C.compareVersion(it.latestVersion, it.installedVersion) > 0; });
      if (!updates.length) { toast('所有已装模组都是最新版'); return; }
      toast('发现 ' + updates.length + ' 个可覆盖更新的模组');
      const u = updates[0];
      window.showModUpdatePrompt({ title: u.title, installedVersion: u.installedVersion, latestVersion: u.latestVersion, downloadUrl: u.downloadUrl || '#' });
    } catch (e) {
      toast('检查更新失败：' + e.message);
    } finally { btn.disabled = false; }
  }

  function initCloudFramework() {
    const C = cloud();
    if (C && C.configured && C.configured()) C.initialize();
    setCloudBadges();
    if (C && C.isReady()) C.auth.onAuthChange(function (user) { setAccountUI(user); });
    setAccountUI(C && C.isReady() ? C.auth.getUser() : null);
    const loginBtn = $('#meLoginBtn');
    if (loginBtn) loginBtn.addEventListener('click', async function () {
      if (!cloudReady()) { toast('尚未接入云端：请先在 supabase-config.js 填入 Supabase 配置'); return; }
      const user = cloud().auth.getUser();
      if (user) {
        await cloud().auth.signOut();
        toast('已退出登录');
        return;
      }
      openAuthModal('signin');
    });
    const upd = $('#meCheckUpdates');
    if (upd) upd.addEventListener('click', runCheckUpdates);

    // 顶部「登录 / 注册」：未登录弹登录框；已登录跳到「我的模组」
    const headerBtn = $('#headerAuthBtn');
    if (headerBtn) headerBtn.addEventListener('click', function () {
      if (!cloudReady()) { toast('尚未接入云端：请先在 supabase-config.js 填入 Supabase 配置'); return; }
      if (cloud().auth.getUser()) { location.hash = '#me'; return; }
      openAuthModal('signin');
    });
    // 上架页的登录提示条
    const uploadLogin = $('#uploadLoginBtn');
    if (uploadLogin) uploadLogin.addEventListener('click', function () {
      if (!cloudReady()) { toast('尚未接入云端：请先在 supabase-config.js 填入 Supabase 配置'); return; }
      openAuthModal('signin');
    });
  }

  // 云端接入后调用：显示「发现新版本」弹窗，覆盖升级不删旧模组
  window.showModUpdatePrompt = function (info) {
    const item = info || {};
    const html = '<span class="badge badge-info">发现新版本</span>' +
      '<h2 style="margin-top:10px">' + esc(item.title || '模组') + '</h2>' +
      '<p>已安装 <code>' + esc(item.installedVersion || '旧版') + '</code> → 最新 <code>' + esc(item.latestVersion || '新版') + '</code></p>' +
      '<div class="update-prompt"><h3>覆盖更新，不用删除旧模组</h3>' +
      '<p>下载新版 ZIP 后交给 openOMSI 启动器，或直接覆盖原模组包；配置、存档与 OMSI 2 原版目录都不会被删除。</p>' +
      '<div class="update-actions"><a class="btn btn-primary" href="' + esc(downloadHref(item.downloadUrl) || '#upload') + '" target="_blank" rel="noopener">获取新版</a>' +
      '<button class="btn btn-outline" data-close-modal>稍后</button></div></div>';
    $('#modalBody').innerHTML = html;
    $('#modalBackdrop').hidden = false;
  };

  function init() {
    const initial = (location.hash || '#home').replace('#', '');
    navigate(['home', 'check', 'upload', 'about', 'me'].includes(initial) ? initial : 'home');
    initCloudFramework();

    $$('[data-nav]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.preventDefault();
        navigate(el.dataset.nav);
      });
    });
    $('#menuToggle').addEventListener('click', function () {
      const open = $('#mainNav').classList.toggle('open');
      $('#menuToggle').setAttribute('aria-expanded', String(open));
    });

    $('#categoryChips').addEventListener('click', function (e) {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      $$('.chip').forEach(function (c) { c.classList.remove('active'); });
      chip.classList.add('active');
      state.cat = chip.dataset.cat;
      renderMods();
    });
    $('#searchInput').addEventListener('input', function (e) { state.query = e.target.value; renderMods(); });
    $('#sortSelect').addEventListener('change', function (e) { state.sort = e.target.value; renderMods(); });
    $('#modGrid').addEventListener('click', function (e) {
      const link = e.target.closest('[data-detail]');
      if (link) { e.preventDefault(); openDetail(link.dataset.detail); }
    });
    $('#modalClose').addEventListener('click', closeModal);
    $('#modalBackdrop').addEventListener('click', async function (e) {
      const dl = e.target.closest('[data-dl]');
      if (dl && cloudReady()) { cloud().mods.incrementDownload(dl.dataset.dl); return; }
      const inst = e.target.closest('[data-installed]');
      if (inst) {
        if (!cloudReady()) return;
        if (!cloud().auth.getUser()) { toast('请先登录'); openAuthModal('signin'); return; }
        try {
          await cloud().mods.markInstalled(inst.dataset.installed, inst.dataset.version);
          toast('已记录为已装 ' + inst.dataset.version);
          loadInstalled();
        } catch (err) { toast('记录失败：' + err.message); }
        return;
      }
      const up = e.target.closest('[data-update]');
      if (up) {
        window.showModUpdatePrompt({
          title: up.dataset.title, installedVersion: up.dataset.installedVer,
          latestVersion: up.dataset.latest, downloadUrl: up.dataset.url
        });
        return;
      }
      const delBtn = e.target.closest('[data-delete-mod]');
      if (delBtn) {
        $('#modalBody').innerHTML = '<span class="badge badge-danger">删除确认</span>' +
          '<h2 style="margin-top:10px">确定删除「' + esc(delBtn.dataset.title || '') + '」？</h2>' +
          '<p>会同时删除云端 ZIP、封面图、所有版本记录和玩家的已装记录，删除后无法恢复。</p>' +
          '<div class="form-actions" style="margin-top:18px">' +
            '<button type="button" class="btn btn-danger" data-confirm-delete="' + esc(delBtn.dataset.deleteMod) + '">确认删除</button>' +
            '<button type="button" class="btn btn-outline" data-close-modal>取消</button>' +
          '</div>';
        return;
      }
      const confirmDel = e.target.closest('[data-confirm-delete]');
      if (confirmDel) {
        if (!cloudReady()) return;
        confirmDel.disabled = true; confirmDel.textContent = '删除中…';
        try {
          await cloud().mods.remove(confirmDel.dataset.confirmDelete);
          closeModal();
          toast('已删除该模组');
          await loadMods();
          await loadInstalled();
        } catch (err) {
          toast('删除失败：' + (err && err.message ? err.message : '请稍后重试'));
          confirmDel.disabled = false; confirmDel.textContent = '确认删除';
        }
        return;
      }
      if (e.target === $('#modalBackdrop') || e.target.closest('[data-close-modal]')) closeModal();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
    loadMods();

    bindDropzone($('#zipDrop'), $('#zipInput'), function (file) {
      currentZip = file;
      $('#dropTitle').textContent = file.name;
      $('#dropSub').textContent = (file.size / 1024 / 1024).toFixed(2) + ' MB · 已选择，正在本地体检';
      $('#formHint').textContent = '体检报告已生成；填写信息后可生成上架条目。';
      handleZip(file, $('#reportContent'), $('#reportFileBadge')).then(function (report) {
        currentReport = report;
        if (report) {
          if (report.metadata && report.metadata.name && !$('#modTitle').value.trim()) $('#modTitle').value = report.metadata.name;
          if (!$('#modSize').value.trim()) $('#modSize').value = report.sizeMB + ' MB';
        }
        $('#reportCard').hidden = false;
      });
    });

    // 封面图：选择后本地预览，发布时随 ZIP 一起上传
    function resetCover() {
      currentCover = null;
      if (currentCoverUrl) { try { URL.revokeObjectURL(currentCoverUrl); } catch (e) {} currentCoverUrl = ''; }
      const input = $('#coverInput');
      if (input) input.value = '';
      const prev = $('#coverPreview');
      if (prev) prev.hidden = true;
      const img = $('#coverPreviewImg');
      if (img) img.removeAttribute('src');
      const rm = $('#coverRemoveBtn');
      if (rm) rm.hidden = true;
      const hint = $('#coverHint');
      if (hint) hint.textContent = '';
    }
    $('#coverInput').addEventListener('change', function () {
      const file = this.files && this.files[0];
      const hint = $('#coverHint');
      if (!file) { resetCover(); return; }
      if (!/^image\//i.test(file.type || '')) {
        toast('封面图必须是图片文件（JPG / PNG / WebP / GIF）');
        resetCover();
        return;
      }
      if (file.size > 3 * 1024 * 1024) {
        toast('封面图超过 3 MB，请压缩后再选择');
        resetCover();
        return;
      }
      if (currentCoverUrl) { try { URL.revokeObjectURL(currentCoverUrl); } catch (e) {} }
      currentCover = file;
      currentCoverUrl = URL.createObjectURL(file);
      $('#coverPreviewImg').src = currentCoverUrl;
      $('#coverPreview').hidden = false;
      $('#coverRemoveBtn').hidden = false;
      hint.textContent = file.name + ' · ' + (file.size / 1024).toFixed(0) + ' KB';
    });
    $('#coverRemoveBtn').addEventListener('click', function () { resetCover(); });

    urlCleaner = bindUrlCleaner();
    $('#uploadForm').addEventListener('submit', function (e) {
      e.preventDefault();
      const rawLink = $('#modUrl').value.trim();
      const entry = buildEntry();
      if (!entry) return;
      lastEntry = entry;
      const json = JSON.stringify(entry, null, 2);
      $('#entryPreview').textContent = json;
      $('#entryCard').hidden = false;
      const actions = $('#cloudPublishActions');
      const hint = $('#entryHint');
      if (cloudReady()) {
        actions.hidden = false;
        hint.textContent = '点「发布到云端模组库」即可上架，玩家端马上就能看到。';
        $('#publishCloudHint').textContent = (currentZip ? '将上传所选 ZIP' : (entry.downloadUrl ? '未选择 ZIP：只登记条目并使用填写的下载链接' : '未选择 ZIP 且未填下载链接：请先选择 ZIP 或填写链接'))
          + (currentCover ? '，并上传封面图' : '') + '（需先登录）。';
      } else {
        actions.hidden = true;
        hint.textContent = '当前未接入云端：请先在 supabase-config.js 填入 Supabase 配置后再发布。';
      }
      $('#entryCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      const wasCleaned = rawLink && rawLink !== entry.downloadUrl;
      toast(wasCleaned
        ? '已自动精简下载链接并生成上架条目'
        : (cloudReady() ? '已生成上架条目，登录后可发布到云端' : '已生成上架条目（云端未接入，暂不能发布）'));
    });
    $('#publishCloudBtn').addEventListener('click', async function () {
      const C = cloud();
      if (!C || !C.isReady()) { toast('尚未接入云端'); return; }
      if (!lastEntry) { toast('请先生成上架条目'); return; }
      if (!C.auth.getUser()) { toast('请先登录后再发布'); openAuthModal('signin'); return; }
      if (!currentZip && !lastEntry.downloadUrl) { toast('请选择模组 ZIP，或填写下载链接'); return; }
      const btn = this;
      const old = btn.textContent;
      btn.disabled = true; btn.textContent = currentZip ? '上传中…' : (currentCover ? '上传封面中…' : '发布中…');
      try {
        const saved = await C.mods.publish(lastEntry, currentZip || null, {
          onProgress: function (p) { btn.textContent = '上传中 ' + Math.round(p * 100) + '%'; },
          coverFile: currentCover || null,
          onCoverProgress: function (p) { btn.textContent = '上传封面 ' + Math.round(p * 100) + '%'; }
        });
        toast('已发布到云端：' + saved.title);
        $('#entryCard').hidden = true;
        await loadMods();
        await loadInstalled();
      } catch (err) {
        toast('发布失败：' + (err && err.message ? err.message : '请稍后重试'));
      } finally { btn.disabled = false; btn.textContent = old; }
    });
    $('#copyEntryBtn').addEventListener('click', async function () {
      const text = $('#entryPreview').textContent;
      try {
        await navigator.clipboard.writeText(text);
        toast('已复制到剪贴板');
      } catch (e) {
        toast('复制失败，请手动选中文本复制');
      }
    });
    $('#clearUploadBtn').addEventListener('click', function () {
      currentZip = null;
      currentReport = null;
      lastEntry = null;
      $('#uploadForm').reset();
      resetCover();
      $('#dropTitle').textContent = '点击选择或拖入模组 ZIP';
      $('#dropSub').textContent = '支持 .zip 本地体检（.7z / .rar 可直接上架，但无法在浏览器内解析）';
      $('#reportCard').hidden = true;
      $('#entryCard').hidden = true;
      $('#cloudPublishActions').hidden = true;
      $('#urlCleanBox').hidden = true;
      $('#formHint').textContent = '选择 ZIP 后即可查看本地体检报告。';
    });

    $('#checkLogBtn').addEventListener('click', function () {
      const text = $('#logInput').value.trim();
      const box = $('#checkResult');
      if (!text) { toast('请先粘贴日志或缺失文件路径'); return; }
      const list = window.OmsiAnalyzer.checkMissingText(text);
      box.hidden = false;
      if (!list.length) {
        box.innerHTML = '<p class="muted">未识别到常见 OMSI 资源路径，可直接粘贴包含 .sco / .sli / .cfg / .dds 的报错行。</p>';
        return;
      }
      box.innerHTML =
        '<div class="report-header"><h4>识别到 ' + list.length + ' 个资源路径</h4><span class="badge badge-info">本地分析</span></div>' +
        '<ul class="dep-list">' + list.map(function (item) {
          return '<li><div><code>' + esc(item.path) + '</code><div class="muted" style="font-size:12px">归属：' + esc(item.category) + ' · 建议搜索词：' + esc(item.keyword) + '</div></div></li>';
        }).join('') + '</ul>' +
        '<p class="muted" style="margin-top:10px">提示：带相同前缀的 .sco/.sli 通常属于同一个对象包或样条包，按建议搜索词查找对应模组即可。</p>';
    });

    bindDropzone($('#checkZipDrop'), $('#checkZipInput'), function (file) {
      handleZip(file, $('#checkZipResult'), null);
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();

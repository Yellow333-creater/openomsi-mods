#!/usr/bin/env node
/**
 * 生成静态 SEO 内容：
 *   - mods/<id>.html   每个模组的静态详情页（搜索引擎可直接收录）
 *   - mods/index.html  全部模组列表页
 *   - index.html       首页模组卡片快照（JS 加载后会被动态列表覆盖）
 *   - sitemap.xml / robots.txt / .nojekyll
 *
 * 用法：
 *   node scripts/gen-seo.mjs --base=https://yourname.github.io/openomsi-mods
 * 不传 --base 时沿用 index.html 里已有的 canonical 地址。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const CAT_LABELS = { map: '地图', vehicle: '车辆', scenery: '景物', spline: '样条', repaint: '涂装', tool: '工具' };
const INSTALL_DEFAULT = '在 openOMSI 启动器 Mods 页 Choose archive 选中 ZIP，或放入 Mods 文件夹';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtSize(s) { return s ? String(s) : '-'; }
function fmtDate(d) { return d ? String(d).slice(0, 10) : ''; }
function safeFile(id) { return String(id || 'mod').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'mod'; }
function cleanDownloadUrl(raw, desc) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/(?:https?:\/\/|www\.)[^\s<>"'`“”‘’（）()\[\]【】《》]+/i);
  if (!m) return '';
  let u = m[0];
  const cjk = u.search(/[\u3400-\u9fff]/);
  if (cjk > 0) u = u.slice(0, cjk);
  u = u.replace(/[.,;:!?。，、；：！？&]+$/, '');
  if (/^www\./i.test(u)) u = 'https://' + u;
  try {
    const p = new URL(u);
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return '';
    if (p.hostname.indexOf('.') < 0) return '';
    if (/^(pan|yun)\.baidu\.com$/i.test(p.hostname) && !p.searchParams.get('pwd')) {
      const code = (String(desc || '').match(/(?:提取码|密码)\s*[:：]?\s*([a-z0-9]{4})\b/i) || [])[1];
      if (code) u += (u.indexOf('?') < 0 ? '?pwd=' : '&pwd=') + code.toLowerCase();
    }
    return u;
  } catch (e) { return ''; }
}

function parseConfig() {
  const txt = fs.readFileSync(path.join(ROOT, 'supabase-config.js'), 'utf8');
  const url = (txt.match(/url:\s*'([^']+)'/) || [])[1] || '';
  const key = (txt.match(/anonKey:\s*'([^']+)'/) || [])[1] || '';
  return { url: url.replace(/\/+$/, ''), key };
}

function resolveBase() {
  const arg = process.argv.find((a) => a.startsWith('--base='));
  if (arg) {
    const b = arg.slice('--base='.length).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(b)) throw new Error('--base 必须是 http(s) 地址');
    return b;
  }
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/<link rel="canonical" href="([^"]+)">/);
  if (m && m[1] && !m[1].includes('__SITE_URL__')) return m[1].replace(/\/+$/, '');
  throw new Error('未指定 --base，且 index.html 里的 canonical 还是占位符。请传入 --base=https://你的站点地址');
}

async function fetchMods(cfg) {
  if (!cfg.url || !cfg.key) throw new Error('supabase-config.js 里没有读到 url / anonKey');
  const res = await fetch(cfg.url + '/rest/v1/mods?select=*&status=eq.published&order=created_at.desc&limit=500', {
    headers: { apikey: cfg.key, Accept: 'application/json' }
  });
  if (!res.ok) throw new Error('读取云端模组失败：HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const rows = await res.json();
  return rows.map((r) => ({
    id: r.id,
    title: r.title || '未命名模组',
    cat: r.cat || 'tool',
    catLabel: r.cat_label || CAT_LABELS[r.cat] || '模组',
    author: r.author || '站长',
    version: r.version || '',
    game: r.game || 'openOMSI',
    size: r.size || '',
    desc: r.desc || '',
    deps: Array.isArray(r.deps) ? r.deps : [],
    install: r.install || INSTALL_DEFAULT,
    downloads: Number(r.downloads) || 0,
    createdAt: r.created_at || '',
    coverUrl: r.cover_path ? cfg.url + '/storage/v1/object/public/mod-files/' + r.cover_path : '',
    downloadUrl: cleanDownloadUrl(r.download_url, r.desc) || (r.file_path ? cfg.url + '/storage/v1/object/public/mod-files/' + r.file_path : '')
  }));
}

const PAGE_CSS = `
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#182534;background:#f5f7fa;line-height:1.7}
a{color:#1d5fd6;text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:820px;margin:0 auto;padding:24px 16px 48px}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:20px;font-size:14px}
.brand{font-weight:700;color:#12263f}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;box-shadow:0 1px 2px rgba(18,38,63,.05)}
h1{font-size:26px;line-height:1.35;margin:8px 0 12px}
h2{font-size:16px;margin:22px 0 8px}
.meta{color:#64748b;font-size:14px;margin:0 0 12px}
.cover{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:10px;margin:12px 0;background:#e8eef5}
.desc{font-size:15px;margin:0 0 8px}
.tags{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.tags span{font-size:12px;background:#eff6ff;color:#1d4ed8;border-radius:999px;padding:2px 10px}
ul{padding-left:20px;margin:8px 0}
.btn{display:inline-block;background:#1d5fd6;color:#fff;padding:10px 18px;border-radius:10px;font-weight:600;margin:16px 8px 0 0}
.btn.alt{background:#fff;color:#1d5fd6;border:1px solid #cbd5e1}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;margin-top:14px}
.item{display:block;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;color:inherit}
.item:hover{text-decoration:none;border-color:#1d5fd6}
.item strong{display:block;color:#12263f;margin-bottom:4px}
.item small{color:#64748b}
.foot{margin-top:24px;color:#64748b;font-size:13px;text-align:center}
code{background:#f1f5f9;border-radius:4px;padding:1px 5px;font-size:13px}
`;

function pageShell({ base, title, desc, canonical, jsonLd, body }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="robots" content="index,follow">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="openOMSI 模组站">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
${canonical.endsWith('/') ? '' : `<meta property="og:url" content="${esc(canonical)}">`}
<link rel="icon" href="../icon-192.png" type="image/png">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
<style>${PAGE_CSS}</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <a class="brand" href="../index.html">openOMSI 模组站</a>
    <span><a href="../index.html">模组库</a> · <a href="../index.html#about">安装指南</a></span>
  </div>
  ${body}
  <p class="foot">openOMSI 模组站 · 本地解析不上传文件 · 模组版权归原作者所有</p>
</div>
</body>
</html>`;
}

function modDetailPage(m, base) {
  const canonical = base + '/mods/' + safeFile(m.id) + '.html';
  const title = m.title + ' - ' + m.catLabel + (m.version ? ' ' + m.version : '') + ' | openOMSI 模组站';
  const desc = (m.desc || (m.title + '，' + m.catLabel + '模组，适用 ' + m.game)).slice(0, 140);
  const cover = m.coverUrl
    ? `<img class="cover" src="${esc(m.coverUrl)}" alt="${esc(m.title)} 封面" loading="lazy">`
    : '';
  const deps = m.deps.length
    ? `<ul>${m.deps.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`
    : '<p>无额外前置</p>';
  const dl = m.downloadUrl
    ? `<a class="btn" href="../index.html?mod=${encodeURIComponent(m.id)}">在模组站查看并下载</a><a class="btn alt" href="${esc(m.downloadUrl)}" rel="nofollow noopener" target="_blank">直接下载文件</a>`
    : '<p>下载链接待补。</p>';
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: m.title,
    description: desc,
    applicationCategory: 'GameModification',
    operatingSystem: 'Windows / openOMSI',
    softwareVersion: m.version || undefined,
    fileSize: m.size || undefined,
    author: { '@type': 'Person', name: m.author },
    datePublished: m.createdAt || undefined,
    url: canonical,
    image: m.coverUrl || undefined,
    downloadUrl: m.downloadUrl || undefined,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' }
  };
  const body = `<div class="card">
    <p class="meta"><a href="../index.html">模组库</a> › <a href="./index.html">全部模组</a> › ${esc(m.catLabel)}</p>
    <h1>${esc(m.title)}</h1>
    <p class="meta">${esc(m.catLabel)} · ${esc(m.version || '-')} · 适用 ${esc(m.game)} · ${esc(fmtSize(m.size))} · 作者 ${esc(m.author)}${m.createdAt ? ' · ' + esc(fmtDate(m.createdAt)) + ' 上架' : ''}</p>
    ${cover}
    <p class="desc">${esc(m.desc || '暂无简介。')}</p>
    ${m.deps.length ? `<div class="tags">${m.deps.map((d) => `<span>${esc(d)}</span>`).join('')}</div>` : ''}
    <h2>前置依赖</h2>
    ${deps}
    <h2>openOMSI 安装方式</h2>
    <p><code>${esc(m.install)}</code></p>
    ${dl}
    <p class="meta" style="margin-top:18px">下载次数 ${m.downloads} · <a href="../index.html#about">查看完整安装指南</a></p>
  </div>`;
  return pageShell({ base, title, desc, canonical, jsonLd, body });
}

function modListPage(mods, base) {
  const canonical = base + '/mods/';
  const title = '全部 OMSI2 模组列表 | openOMSI 模组站';
  const desc = 'openOMSI 模组站收录的全部 OMSI 2 / openOMSI 模组，包括地图、车辆、涂装、景物与样条模组，可直接查看详情与下载。';
  const items = mods.length
    ? `<div class="grid">${mods.map((m) => `<a class="item" href="./${safeFile(m.id)}.html"><strong>${esc(m.title)}</strong><small>${esc(m.catLabel)} · ${esc(m.version || '-')} · ${esc(m.author)}</small></a>`).join('')}</div>`
    : '<p>暂无模组。</p>';
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    description: desc,
    url: canonical,
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: mods.map((m, i) => ({
        '@type': 'ListItem', position: i + 1, name: m.title, url: base + '/mods/' + safeFile(m.id) + '.html'
      }))
    }
  };
  const body = `<div class="card">
    <h1>全部模组</h1>
    <p class="meta">共 ${mods.length} 个模组 · <a href="../index.html">返回模组站首页</a></p>
    ${items}
  </div>`;
  return pageShell({ base, title, desc, canonical, jsonLd, body });
}

function snapshotHtml(mods) {
  if (!mods.length) return '';
  return mods.map((m) => {
    const thumb = m.coverUrl
      ? `<div class="mod-thumb has-cover ${esc(m.cat)}"><img src="${esc(m.coverUrl)}" alt="${esc(m.title)} 封面" loading="lazy"><span class="sample-tag">可下载</span></div>`
      : `<div class="mod-thumb ${esc(m.cat)}"><span class="sample-tag">可下载</span>${esc(m.catLabel.slice(0, 2))}</div>`;
    const footLeft = m.downloads ? `${m.author} · ${m.downloads} 次` : m.author;
    return `<article class="mod-card">${thumb}<div class="mod-body"><div class="mod-meta"><span>${esc(m.catLabel)}</span><span>·</span><span>${esc(m.version || '-')}</span><span>·</span><span>${esc(m.size || '-')}</span></div><h3 class="mod-title">${esc(m.title)}</h3><p class="mod-desc">${esc(m.desc || '')}</p></div><div class="mod-foot"><span>${esc(footLeft)}</span><a href="mods/${safeFile(m.id)}.html">查看详情</a></div></article>`;
  }).join('');
}

async function main() {
  const base = resolveBase();
  const cfg = parseConfig();
  const mods = await fetchMods(cfg);

  // 1. 静态模组详情页
  const modsDir = path.join(ROOT, 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  for (const f of fs.readdirSync(modsDir)) {
    if (f.endsWith('.html')) fs.unlinkSync(path.join(modsDir, f));
  }
  for (const m of mods) {
    fs.writeFileSync(path.join(modsDir, safeFile(m.id) + '.html'), modDetailPage(m, base), 'utf8');
  }
  fs.writeFileSync(path.join(modsDir, 'index.html'), modListPage(mods, base), 'utf8');

  // 2. 首页：替换占位符 + 写入卡片快照
  const indexPath = path.join(ROOT, 'index.html');
  let html = fs.readFileSync(indexPath, 'utf8');
  const oldCanon = (html.match(/<link rel="canonical" href="([^"]+)">/) || [])[1] || '';
  const oldBase = oldCanon && !oldCanon.includes('__SITE_URL__') ? oldCanon.replace(/\/+$/, '') : '';
  html = html.replace(/__SITE_URL__/g, base);
  if (oldBase && oldBase !== base) html = html.split(oldBase).join(base);
  const start = '<!-- SEO_SNAPSHOT_START -->';
  const end = '<!-- SEO_SNAPSHOT_END -->';
  const i = html.indexOf(start), j = html.indexOf(end);
  if (i >= 0 && j > i) {
    html = html.slice(0, i + start.length) + snapshotHtml(mods) + html.slice(j);
  }
  fs.writeFileSync(indexPath, html, 'utf8');

  // 3. sitemap.xml
  const urls = [`${base}/`, `${base}/mods/`].concat(mods.map((m) => `${base}/mods/${safeFile(m.id)}.html`));
  const lastmod = new Date().toISOString().slice(0, 10);
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(u)}</loc><lastmod>${lastmod}</lastmod><changefreq>daily</changefreq><priority>${u === base + '/' ? '1.0' : '0.8'}</priority></url>`).join('\n')}
</urlset>
`;
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), sitemap, 'utf8');

  // 4. robots.txt + .nojekyll
  fs.writeFileSync(path.join(ROOT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`, 'utf8');
  fs.writeFileSync(path.join(ROOT, '.nojekyll'), '', 'utf8');

  console.log(`base: ${base}`);
  console.log(`mods: ${mods.length} -> ${mods.map((m) => 'mods/' + safeFile(m.id) + '.html').join(', ') || '(无)'}`);
  console.log(`sitemap: ${urls.length} urls`);
}

main().catch((e) => { console.error('gen-seo failed:', e.message); process.exit(1); });

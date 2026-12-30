(function (global) {
  'use strict';

  const KNOWN_DIRS = {
    MAPS: { target: 'content/maps', label: '地图' },
    VEHICLES: { target: 'content/Vehicles', label: '车辆' },
    SCENERYOBJECTS: { target: 'content/Sceneryobjects', label: '景物对象' },
    SPLINES: { target: 'content/Splines', label: '样条' },
    TEXTURE: { target: 'content/Texture', label: '贴图' },
    SCRIPTS: { target: 'content/Scripts', label: '脚本' },
    SOUNDS: { target: 'content/Sounds', label: '音效' },
    FONTS: { target: 'content/Fonts', label: '字体' },
    HUMANS: { target: 'content/Humans', label: '人物' },
    TICKETPACKS: { target: 'content/TicketPacks', label: '票册' },
    TRAINS: { target: 'content/Trains', label: '列车' },
    TRACKS: { target: 'content/Tracks', label: '轨道' },
    MATERIALS: { target: 'content/Materials', label: '材质' },
    HOSTINGS: { target: 'content/Hostings', label: '托管' },
    COMPANY: { target: 'content/Company', label: '公司' },
    HOFS: { target: 'content/HOFs', label: '共享 depot' },
    ARCHIVES: { target: 'content/Archives', label: '归档包' },
    PLUGINS: { target: 'content/Plugins', label: '插件' },
    DRIVERS: { target: 'content/Drivers', label: '司机' },
    WEATHER: { target: 'content/Weather', label: '天气' }
  };

  const TEXT_EXTS = new Set(['cfg', 'map', 'sco', 'sli', 'bus', 'cti', 'ovh', 'hum', 'osc', 'hsl', 'sln', 'txt', 'ini', 'rep']);
  const DANGEROUS_EXTS = new Set(['exe', 'dll', 'bat', 'cmd', 'scr', 'msi', 'com', 'vbs', 'ps1']);

  function extOf(name) {
    const i = name.lastIndexOf('.');
    return i > 0 ? name.slice(i + 1).toLowerCase() : '';
  }

  function loadJsZip() {
    if (global.JSZip) return Promise.resolve(global.JSZip);
    if (global.__jszipLoading) return global.__jszipLoading;
    global.__jszipLoading = new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
      s.onload = function () {
        if (global.JSZip) resolve(global.JSZip);
        else reject(new Error('ZIP 解析库加载异常，请刷新页面重试。'));
      };
      s.onerror = function () { reject(new Error('ZIP 解析库未能加载，请检查网络后重试。')); };
      document.head.appendChild(s);
    });
    return global.__jszipLoading;
  }

  function decodeText(bytes) {
    if (!bytes || !bytes.length) return { text: '', encoding: '空', suspect: false };
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16LE (BOM)', suspect: false };
    }
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
      return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16BE (BOM)', suspect: false };
    }
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8 (BOM)', suspect: false };
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return { text, encoding: /[^\x00-\x7F]/.test(text) ? 'UTF-8 (无 BOM)' : 'ASCII', suspect: false };
    } catch (e) {
      let text = '';
      try {
        text = new TextDecoder('gb18030').decode(bytes);
        return { text, encoding: 'ANSI / GB18030', suspect: true };
      } catch (e2) {
        text = new TextDecoder('windows-1252').decode(bytes);
        return { text, encoding: 'ANSI / Windows-1252', suspect: true };
      }
    }
  }

  function parseCfgLines(text) {
    const result = {};
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length - 1; i++) {
      const m = lines[i].trim().match(/^\[([^\]]+)\]/);
      if (m) {
        const key = m[1].trim();
        const value = lines[i + 1].trim();
        if (key && value && !value.startsWith('[')) {
          if (Object.prototype.hasOwnProperty.call(result, key)) {
            if (!Array.isArray(result[key])) result[key] = [result[key]];
            result[key].push(value);
          } else {
            result[key] = value;
          }
        }
      }
    }
    return result;
  }

  function normalizePath(p) {
    return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
  }

  function extractReferences(text) {
    const refs = new Set();
    const patterns = [
      /(?:Sceneryobjects|Splines|Vehicles|Maps|Texture|Sounds|Scripts|Humans|Trains)\s*\\[^\r\n"'<>]{2,160}/gi,
      /\[(?:sceneryobject|splineobject|object|spline|depot|constfile|model|sound|script)\]\s*\r?\n\s*([^\r\n\[\]]{2,160})/gi
    ];
    patterns.forEach(function (re) {
      let m;
      while ((m = re.exec(text)) !== null) {
        const raw = (m[1] || m[0]).trim();
        if (/^[A-Za-z0-9_.\-\\/ ]+$/.test(raw) && !raw.includes('..')) refs.add(raw);
      }
    });
    return Array.from(refs);
  }

  async function analyzeZip(file) {
    const JSZip = await loadJsZip();
    let zip;
    try {
      zip = await JSZip.loadAsync(file);
    } catch (e) {
      throw new Error('无法解压该 ZIP 文件，请确认文件未损坏且为标准 ZIP 格式。');
    }

    const entries = Object.keys(zip.files).map(function (k) { return zip.files[k]; }).filter(function (e) { return !e.dir; });
    const dirCounts = {};
    const extCounts = {};
    const issues = [];
    const refs = new Set();
    const cfgFiles = [];
    let suspectEncodings = 0;
    let osxJunk = 0;
    let dangerous = 0;
    let pathRisk = 0;
    let totalBytes = 0;

    for (const entry of entries) {
      const rawName = entry.name;
      const path = normalizePath(rawName);
      const parts = path.split('/');
      const top = (parts[0] || '').toUpperCase();
      const ext = extOf(path);
      extCounts[ext] = (extCounts[ext] || 0) + 1;
      totalBytes += (entry._data && entry._data.uncompressedSize) || 0;

      if (/^__MACOSX$/i.test(parts[0]) || /(^|\/)\._/.test(path) || /(^|\/)\.DS_Store$/i.test(path)) {
        osxJunk++;
        continue;
      }
      if (/^[A-Za-z]:/.test(rawName) || path.includes('../') || path.startsWith('/')) {
        pathRisk++;
      }
      if (DANGEROUS_EXTS.has(ext)) dangerous++;
      if (/[\u4e00-\u9fff]/.test(path)) {
        issues.push({ level: 'warn', text: '文件名含中文：' + path + '，在部分 OMSI 非 Unicode 环境下可能读取失败。' });
      }

      if (KNOWN_DIRS[top]) {
        dirCounts[top] = (dirCounts[top] || 0) + 1;
      } else if (parts.length > 1) {
        dirCounts['__UNKNOWN__:' + (parts[0] || '')] = (dirCounts['__UNKNOWN__:' + (parts[0] || '')] || 0) + 1;
      }

      if (/(^|\/)global\.cfg$/i.test(path)) cfgFiles.push(entry);

      if (TEXT_EXTS.has(ext)) {
        const bytes = await entry.async('uint8array');
        const decoded = decodeText(bytes);
        if (decoded.suspect) suspectEncodings++;
        extractReferences(decoded.text).forEach(function (r) { refs.add(r); });
      }
    }

    let metadata = null;
    let tileCount = 0;
    if (cfgFiles.length) {
      const bytes = await cfgFiles[0].async('uint8array');
      const decoded = decodeText(bytes);
      const kv = parseCfgLines(decoded.text);
      tileCount = Array.isArray(kv.map) ? kv.map.length : (kv.map ? 1 : 0);
      metadata = {
        path: normalizePath(cfgFiles[0].name),
        encoding: decoded.encoding,
        name: kv.name || kv.title || '',
        description: kv.description || '',
        version: kv.version || ''
      };
    }

    const dirs = Object.keys(dirCounts).map(function (k) {
      if (k.startsWith('__UNKNOWN__:')) {
        const name = k.slice('__UNKNOWN__:'.length);
        return { name: name, target: '未识别', count: dirCounts[k], known: false };
      }
      return { name: k, target: KNOWN_DIRS[k].target, label: KNOWN_DIRS[k].label, count: dirCounts[k], known: true };
    }).sort(function (a, b) { return b.count - a.count; });

    dirs.filter(function (d) { return !d.known; }).forEach(function (d) {
      issues.push({ level: 'warn', text: '顶层目录「' + d.name + '/」不在标准 OMSI 2 目录中，请确认安装位置。' });
    });
    if (dirs.some(function (d) { return d.name === 'MAPS'; }) && !cfgFiles.length) {
      issues.push({ level: 'danger', text: '包含 Maps/ 但未找到 global.cfg，地图可能无法被游戏识别。' });
    }
    if (suspectEncodings > 0) {
      issues.push({ level: 'warn', text: '有 ' + suspectEncodings + ' 个文本文件为非标准 ANSI/GB 编码，OMSI 2 对 UTF-8/中文编码支持不稳定，建议转换为 UTF-16LE。' });
    }
    if (osxJunk > 0) {
      issues.push({ level: 'warn', text: '检测到 ' + osxJunk + ' 个 macOS 垃圾文件（__MACOSX / .DS_Store），发布前建议移除。' });
    }
    if (pathRisk > 0) {
      issues.push({ level: 'danger', text: '检测到 ' + pathRisk + ' 个绝对路径或上级目录跳转（../），存在覆盖游戏外文件的风险。' });
    }
    if (dangerous > 0) {
      issues.push({ level: 'danger', text: '检测到 ' + dangerous + ' 个可执行/动态库文件，社区站点通常禁止打包此类文件。' });
    }
    if (!issues.length) {
      issues.push({ level: 'ok', text: '未发现目录、编码或安全异常，可以做进一步人工复核。' });
    }

    const refList = Array.from(refs).slice(0, 60);
    return {
      fileName: file.name,
      sizeMB: (totalBytes / 1024 / 1024).toFixed(2),
      fileCount: entries.length,
      dirs: dirs,
      extCounts: extCounts,
      metadata: metadata,
      tileCount: tileCount,
      refs: refList,
      issues: issues,
      topExts: Object.keys(extCounts).sort(function (a, b) { return extCounts[b] - extCounts[a]; }).slice(0, 8)
    };
  }

  function checkMissingText(text) {
    const re = /(?:[A-Za-z]:\\)?[A-Za-z0-9_ .\-\\]+\\(?:[A-Za-z0-9_ .\-]+\\)*[A-Za-z0-9_ .\-]+\.(?:sco|sli|bus|cti|cfg|map|dds|tga|ogg|wav|png|bmp|osc|hsl|sln|rep)|[A-Za-z0-9_\-]+\.(?:sco|sli|bus|cti|dds|tga|ogg)/gi;
    const found = new Set();
    let m;
    while ((m = re.exec(text)) !== null) {
      const clean = m[0].trim().replace(/^[A-Za-z]:\\/, '');
      found.add(clean);
    }
    const list = Array.from(found).slice(0, 80).map(function (path) {
      const norm = normalizePath(path);
      const parts = norm.split('/');
      const file = parts[parts.length - 1];
      const folder = parts.length > 1 ? parts[0].toUpperCase() : '';
      const category = KNOWN_DIRS[folder] ? KNOWN_DIRS[folder].label : (folder || '未知目录');
      const stem = file.replace(/\.[^.]+$/, '');
      const keywords = stem.split(/[_\-. ]+/).filter(function (s) { return s.length >= 2; }).slice(0, 3).join(' ');
      return { path: path, category: category, keyword: keywords || stem };
    });
    return list;
  }

  global.OmsiAnalyzer = {
    KNOWN_DIRS: KNOWN_DIRS,
    loadJsZip: loadJsZip,
    decodeText: decodeText,
    parseCfgLines: parseCfgLines,
    analyzeZip: analyzeZip,
    checkMissingText: checkMissingText
  };
})(window);

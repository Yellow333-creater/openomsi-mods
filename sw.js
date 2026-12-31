// 弃用离线缓存：旧版缓存优先策略会导致修复后的脚本无法生效。
// 浏览器检测到本文件更新时，立即清空旧缓存并注销 Service Worker。
self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (ks) {
        return Promise.all(ks.filter(function (k) { return k.indexOf('omsi2-mods') === 0; })
          .map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.registration.unregister(); })
      .then(function () { return self.skipWaiting(); })
  );
});

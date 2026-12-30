# openOMSI 模组站 · Supabase 免费后端接入说明

本目录已经把模组站的云端适配层（`cloud.js`）从「等待 WorkBuddy 云服务」切换为 **Supabase Free** 实现。
不填配置时站点仍是原来的静态模式；填好配置后自动启用登录、云端模组库、ZIP 上传、已装记录与覆盖更新提示。

## 一、开通（约 5 分钟，全程免费）

1. 打开 https://supabase.com 注册并 **New project**（Region 建议选 Singapore 或 Tokyo，国内访问更快）。
2. 进入左侧 **SQL Editor → New query**，把 `supabase/schema.sql` 的全部内容粘贴进去，点 **Run**。
   脚本会创建 `mods`、`mod_versions`、`user_mods` 三张表、行级权限（RLS）、公开存储桶 `mod-files` 与下载计数函数，可重复执行。
3. 进入 **Project Settings → API Keys**，复制：
   - **Project URL**（在 Integrations → Data API 页的 API URL 去掉 `/rest/v1/`，形如 `https://xxxx.supabase.co`）
   - **anon public** key（点「查看旧版 API 密钥」展开后复制，`eyJ...` 开头；新版界面里的 `sb_publishable_...` 也可用）
4. **关闭邮箱验证**（重要）：左侧 **Authentication → Sign In / Providers → Email**，把 **Confirm email** 关掉并保存。
   否则注册后必须点邮件里的链接才能登录，而免费版邮件送达率低、确认链接还会跳回 localhost。
5. 把 Project URL 和 key 填进 `supabase-config.js`：

   ```js
   window.__SUPABASE_CONFIG__ = {
     url: 'https://xxxx.supabase.co',
     anonKey: 'eyJhbGciOi...'
   };
   ```

   > 不要填 `service_role` / `sb_secret_...` key，它拥有绕过 RLS 的最高权限，不能放在前端。
   > 站长账号 uid 填在 `ownerId`；同时要把 `supabase/schema.sql` 里 3 处删除策略的站长 uid 改成同一个值（脚本默认已填当前站长 `255b8fb8-6a0e-4dd4-b1ba-70aa09976e7d`）。
6. 重新部署站点：把 `omsi2-mods` 里的站点文件（`index.html`、`styles.css`、`app.js`、`analyzer.js`、`supabase-config.js`、`cloud.js`、`mods.json`、`manifest.webmanifest`、`icon-192.png`、`icon-512.png`、`sw.js`）发布到原来的托管即可，链接不变。已打包好一份 `../omsi2-mods-supabase.zip` 可直接上传。

> 若 `schema.sql` 是旧版脚本建的库，请再执行一次脚本末尾的「5. 表级授权」段落（`grant select on public.mods ...`），否则匿名读取会报 `permission denied`。新版脚本已包含。
>
> 旧库启用封面图需补一列：`alter table public.mods add column if not exists cover_path text not null default '';`（新版 `schema.sql` 已包含，可整段重跑）。

## 二、现在能做什么

| 功能 | 说明 |
|---|---|
| 邮箱注册 / 登录 / 退出 | 我的模组页点「登录 / 注册」；会话保存在浏览器 localStorage，自动续期 |
| 云端模组库 | 首页优先读取 Supabase `mods` 表；读取失败自动回退到本地 `mods.json` |
| 发布模组 | 上架模组页上传 ZIP → 生成条目 → 「发布到云端模组库」：ZIP 传到 `mod-files/<用户id>/<模组id>/<版本>/`，元数据写入 `mods` 与 `mod_versions`；也可只填蓝奏云/GitHub Releases 链接不发文件 |
| 封面图 | 上架页可选上传 JPG / PNG / WebP（≤ 3 MB），存到 `mod-files/<用户id>/<模组id>/cover/`，公开直链写进 `mods.cover_path`；模组卡片与详情页自动显示 |
| 站长标识 | `supabase-config.js` 里的 `ownerId` 为站长账号 uid；该账号登录后顶栏显示「👤 昵称 · 站长」，「我的模组」显示站长徽标，其发布的模组带「站长 / 站长发布」标签 |
| 删除模组（仅站长） | 站长打开任意云端模组详情 →「删除此模组」→ 确认：同时清理 Storage 里的 ZIP/封面与数据库记录（版本、已装记录级联删除）。普通作者看不到按钮，数据库 RLS 也只允许站长 uid 删除 |
| 下载 | 云端文件走 Storage 公开直链；点击下载时调用 `increment_mod_downloads` 计数 +1 |
| 标记已装 | 模组详情里点「标记为已装」，写入 `user_mods` |
| 检查更新 / 覆盖更新 | 我的模组页点「检查更新」，版本更高时弹出「发现新版本」提示，一键获取新版 |

## 三、免费额度与注意

- Supabase Free：数据库 500 MB、Storage 1 GB、Auth 5 万月活；**项目连续 7 天无访问会被暂停**，访问一次即恢复。
- Storage 免费版默认单文件上限 **50 MB**；超过 50 MB 的模组请传到蓝奏云 / GitHub Releases，在表单里填下载链接即可（只登记条目，不上传文件）。
- 上传路径限制为 `mod-files/<自己的用户id>/...`，RLS 保证只能写自己的目录；`mods`、`mod_versions` 只有作者本人能改。
- 免费项目不要放敏感数据，定期在 Supabase 后台导出备份。

## 四、自测方法

1. 未填 `supabase-config.js` 时打开站点：右上角应显示「本地模式」，登录按钮禁用，首页展示 `mods.json` 的示例条目。
2. 填好并部署后打开：右上角显示「云端已连接」。
3. 注册一个账号 → 上架模组页选 ZIP → 生成条目 → 发布到云端 → 回到模组库应看到新模组。
4. 打开详情点「标记为已装」→ 我的模组页点「检查更新」应显示「已是最新」；在 Supabase 表里把该模组 `version` 改成更高版本后再点，应弹出「发现新版本」。

/**
 * openOMSI 模组站 · Supabase 配置
 *
 * 开通步骤（全程免费）：
 *   1. 打开 https://supabase.com 注册并新建项目（Region 建议选 Singapore / Tokyo）
 *   2. 进入 SQL Editor，粘贴并运行 supabase/schema.sql 的全部内容
 *   3. 进入 Project Settings → API，复制 Project URL 和 anon public key，填到下面
 *   4. 重新部署站点（把 omsi2-mods 目录内容重新发布即可）
 *
 * 说明：anon key 是公开的客户端密钥，权限由数据库 RLS 策略控制，可以安全地放在前端；
 *      不要把 service_role key 填到这里。留空时站点以「本地模式」运行（仅静态 mods.json）。
 */
window.__SUPABASE_CONFIG__ = {
  url: 'https://ioaeeocpvolnilggmvfl.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlvYWVlb2Nwdm9sbmlsZ2dtdmZsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg1OTE1MTEsImV4cCI6MjExNDE2NzUxMX0.irApY6_GK8RTd8MbqMsEeN3yJ4ctyZdBrpCypHLY9lg',
  // 站长账号（SImoYou默）：只有这个账号能看到「站长」标签并删除模组，数据库 RLS 也按这个 uid 限制删除
  ownerId: '255b8fb8-6a0e-4dd4-b1ba-70aa09976e7d'
};

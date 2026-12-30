-- ============================================================
-- openOMSI 模组站 · Supabase 初始化脚本（免费版即可）
-- 用法：Supabase 控制台 → SQL Editor → New query → 粘贴本文件全部内容 → Run
-- 说明：可重复执行（幂等）；会创建 3 张表、RLS 策略、公开存储桶 mod-files 与下载计数函数
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- 1. 表结构 ----------
create table if not exists public.mods (
  id           text primary key,
  title        text not null,
  cat          text not null default 'vehicle',
  cat_label    text not null default '模组',
  author       text not null default '站长',
  author_id    uuid references auth.users(id) on delete set null,
  version      text not null default 'v1.0',
  game         text not null default 'openOMSI',
  size         text not null default '',
  "desc"       text not null default '',
  deps         text[] not null default '{}',
  download_url text not null default '',
  file_path    text not null default '',
  cover_path   text not null default '',
  install      text not null default '',
  downloads    integer not null default 0,
  status       text not null default 'published' check (status in ('published', 'pending', 'hidden')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.mod_versions (
  id           bigserial primary key,
  mod_id       text not null references public.mods(id) on delete cascade,
  version      text not null,
  file_path    text not null default '',
  download_url text not null default '',
  size         text not null default '',
  changelog    text not null default '',
  created_at   timestamptz not null default now(),
  unique (mod_id, version)
);

create table if not exists public.user_mods (
  user_id           uuid not null references auth.users(id) on delete cascade,
  mod_id            text not null references public.mods(id) on delete cascade,
  installed_version text not null,
  installed_at      timestamptz not null default now(),
  primary key (user_id, mod_id)
);

create index if not exists mods_cat_idx on public.mods (cat);
create index if not exists mods_created_idx on public.mods (created_at desc);
create index if not exists mod_versions_mod_idx on public.mod_versions (mod_id);

-- 旧库升级：补上封面图列（新库建表时已包含，重复执行安全）
alter table public.mods add column if not exists cover_path text not null default '';

-- updated_at 自动刷新
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists mods_touch_updated_at on public.mods;
create trigger mods_touch_updated_at
  before update on public.mods
  for each row execute function public.touch_updated_at();

-- ---------- 2. 行级权限（RLS） ----------
alter table public.mods enable row level security;
alter table public.mod_versions enable row level security;
alter table public.user_mods enable row level security;

-- mods：所有人可读已上架；作者可读/写自己的条目
drop policy if exists "mods_public_read" on public.mods;
create policy "mods_public_read" on public.mods
  for select using (status = 'published');

drop policy if exists "mods_author_read" on public.mods;
create policy "mods_author_read" on public.mods
  for select using (auth.uid() = author_id);

drop policy if exists "mods_author_insert" on public.mods;
create policy "mods_author_insert" on public.mods
  for insert with check (auth.uid() = author_id);

drop policy if exists "mods_author_update" on public.mods;
create policy "mods_author_update" on public.mods
  for update using (auth.uid() = author_id) with check (auth.uid() = author_id);

-- 删除仅限站长（uid 与 supabase-config.js 里的 ownerId 保持一致；站长可删任何模组）
drop policy if exists "mods_author_delete" on public.mods;
drop policy if exists "mods_owner_delete" on public.mods;
create policy "mods_owner_delete" on public.mods
  for delete to authenticated using (auth.uid() = '255b8fb8-6a0e-4dd4-b1ba-70aa09976e7d'::uuid);

-- mod_versions：已上架模组的版本对所有人可读；作者可写自己的版本
drop policy if exists "mod_versions_public_read" on public.mod_versions;
create policy "mod_versions_public_read" on public.mod_versions
  for select using (
    exists (select 1 from public.mods m where m.id = mod_id and m.status = 'published')
  );

drop policy if exists "mod_versions_author_read" on public.mod_versions;
create policy "mod_versions_author_read" on public.mod_versions
  for select using (
    exists (select 1 from public.mods m where m.id = mod_id and m.author_id = auth.uid())
  );

drop policy if exists "mod_versions_author_insert" on public.mod_versions;
create policy "mod_versions_author_insert" on public.mod_versions
  for insert with check (
    exists (select 1 from public.mods m where m.id = mod_id and m.author_id = auth.uid())
  );

drop policy if exists "mod_versions_author_update" on public.mod_versions;
create policy "mod_versions_author_update" on public.mod_versions
  for update using (
    exists (select 1 from public.mods m where m.id = mod_id and m.author_id = auth.uid())
  ) with check (
    exists (select 1 from public.mods m where m.id = mod_id and m.author_id = auth.uid())
  );

-- 删除仅限站长
drop policy if exists "mod_versions_author_delete" on public.mod_versions;
drop policy if exists "mod_versions_owner_delete" on public.mod_versions;
create policy "mod_versions_owner_delete" on public.mod_versions
  for delete to authenticated using (auth.uid() = '255b8fb8-6a0e-4dd4-b1ba-70aa09976e7d'::uuid);

-- user_mods：每个用户只能读写自己的安装记录
drop policy if exists "user_mods_own" on public.user_mods;
create policy "user_mods_own" on public.user_mods
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ---------- 3. 存储桶 mod-files（公开读，登录用户只能写自己的目录） ----------
insert into storage.buckets (id, name, public)
values ('mod-files', 'mod-files', true)
on conflict (id) do update set public = true;

drop policy if exists "mod_files_public_read" on storage.objects;
create policy "mod_files_public_read" on storage.objects
  for select using (bucket_id = 'mod-files');

drop policy if exists "mod_files_author_insert" on storage.objects;
create policy "mod_files_author_insert" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'mod-files' and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "mod_files_author_update" on storage.objects;
create policy "mod_files_author_update" on storage.objects
  for update to authenticated using (
    bucket_id = 'mod-files' and (storage.foldername(name))[1] = auth.uid()::text
  ) with check (
    bucket_id = 'mod-files' and (storage.foldername(name))[1] = auth.uid()::text
  );

-- 删除存储对象仅限站长（可清理任何作者的 ZIP / 封面）
drop policy if exists "mod_files_author_delete" on storage.objects;
drop policy if exists "mod_files_owner_delete" on storage.objects;
create policy "mod_files_owner_delete" on storage.objects
  for delete to authenticated using (
    bucket_id = 'mod-files' and auth.uid() = '255b8fb8-6a0e-4dd4-b1ba-70aa09976e7d'::uuid
  );

-- ---------- 4. 下载计数（匿名可调用，只做 +1） ----------
create or replace function public.increment_mod_downloads(p_mod_id text)
returns void language sql security definer set search_path = public as $$
  update public.mods set downloads = downloads + 1
  where id = p_mod_id and status = 'published';
$$;

grant execute on function public.increment_mod_downloads(text) to anon, authenticated;

-- ---------- 5. 表级授权（RLS 之前必须先有表权限；重复执行安全） ----------
-- 部分项目不会自动给 public 下的新表授予 anon/authenticated 权限，这里显式补上。
-- 注意：真正的数据隔离仍由上面的 RLS 策略负责，这里只放开到「能用」级别。
grant usage on schema public to anon, authenticated;

grant select on public.mods, public.mod_versions to anon, authenticated;
grant insert, update, delete on public.mods, public.mod_versions to authenticated;
grant select, insert, update, delete on public.user_mods to authenticated;
grant usage, select on sequence public.mod_versions_id_seq to authenticated;

-- 让 PostgREST 立即刷新权限缓存
notify pgrst, 'reload schema';

-- JEXRA Skill Creator table & private Row Level Security policies
-- Paste this entire file into your Supabase SQL Editor and click Run.

create table if not exists public.skills (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  category text not null,
  target_platform text not null,
  polishing_prompt text not null check (char_length(polishing_prompt) between 1 and 3000),
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists skills_user_updated_idx
  on public.skills (user_id, updated_at desc);

alter table public.skills enable row level security;

drop policy if exists "skills_select_own" on public.skills;
drop policy if exists "skills_insert_own" on public.skills;
drop policy if exists "skills_update_own" on public.skills;
drop policy if exists "skills_delete_own" on public.skills;

create policy "skills_select_own"
  on public.skills
  for select
  to authenticated
  using (auth.uid() = user_id);

create policy "skills_insert_own"
  on public.skills
  for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "skills_update_own"
  on public.skills
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "skills_delete_own"
  on public.skills
  for delete
  to authenticated
  using (auth.uid() = user_id);

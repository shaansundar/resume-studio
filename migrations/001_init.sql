-- Accounts, sessions, login throttling and AI usage for hosted mode.
-- Resume files are not here: they live on the volume, one folder per user id.

create table users (
  id            uuid primary key,
  email         text not null unique check (email = lower(email)),
  password_hash text not null,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz,
  disabled      boolean not null default false
);

-- Only the SHA-256 of the cookie token is stored, so a database leak does not leak sessions.
create table sessions (
  token_hash   text primary key,
  user_id      uuid not null references users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  last_seen_at timestamptz not null default now(),
  user_agent   text
);
create index sessions_user_idx on sessions (user_id);
create index sessions_expires_idx on sessions (expires_at);

-- Fixed-window counters for sign-in, sign-up and password checks.
create table auth_attempts (
  key          text primary key,
  count        integer not null,
  window_start timestamptz not null
);

-- AI requests per user per UTC day (the daily cap).
create table ai_usage (
  user_id  uuid not null references users(id) on delete cascade,
  day      date not null,
  requests integer not null default 0,
  primary key (user_id, day)
);

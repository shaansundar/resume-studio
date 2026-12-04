# Deploying Resume Studio on Railway

One Railway project, two services: the app (built from the `Dockerfile` in this repo) and a Postgres database. Accounts, sessions and AI usage live in Postgres; each person's resumes live as files on a volume attached to the app.
Railway has no sign-in product of its own, so sign-in is built in: email and password, behind an invite code you choose.

## What you need

- A Railway project with a **Postgres** service.
- An **OpenCode API key** (the one shared AI key; people choose among four models, see `docs/decisions.md`).
- An **invite code** you make up (8 characters or more). Anyone who has it can create an account.

## Variables on the app service

| Variable | Value |
|---|---|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}`, a reference to the Postgres service (private network, no SSL needed; a public proxy URL needs `?sslmode=require`) |
| `OPENCODE_API_KEY` | your key, as a **sealed** variable |
| `SIGNUP_INVITE_CODE` | your invite code. Change it to close sign-up |
| `RESUME_MODE` | `hosted` (the image already sets it) |

Railway provides the rest: `PORT`, `RAILWAY_PUBLIC_DOMAIN` (the app answers only to that host, and to any in `RESUME_PUBLIC_HOST` / `RESUME_ALLOWED_HOSTS` for a custom domain, comma separated, no scheme) and `RAILWAY_VOLUME_MOUNT_PATH` once you attach a volume.
The app refuses to start, and says what is missing, if the database, the key, the invite code, a host or the data folder is absent.

Optional tuning:

| Variable | Default | Meaning |
|---|---|---|
| `AI_DAILY_LIMIT_PER_USER` | 100 | AI requests per person per UTC day |
| `MAX_RESUMES_PER_USER` | 50 | resumes per account |
| `MAX_USER_BYTES` | 26214400 | bytes of resumes per account (25 MB) |
| `SESSION_DAYS` | 30 | sign-in lasts this long after the last visit |
| `TRASH_DAYS` | 14 | deleted resumes are purged after this many days |
| `TRUST_PROXY_HOPS` | 1 | proxies in front of the app, for the client address used by sign-in throttling |
| `RESUME_RENDER_CONCURRENCY` | 2 | PDF renders at once |
| `OPENCODE_BASE_URL` | `https://opencode.ai/inference` | only to point at a different gateway |

## Steps

1. Create the project and add the **Postgres** service.
2. Create an empty **app service** (do not deploy yet). Attach a **volume** to it, mounted at `/data`, and generate a **domain** for it.
3. Set the variables above on the app service. Set `OPENCODE_API_KEY` yourself in the dashboard as a sealed variable, so the key never passes through a chat or a shell history.
4. Deploy (`railway up` from this folder, or connect the repository). Railway builds the `Dockerfile`; `railway.toml` sets the health check (`/health`) and one replica. A deploy before step 3 fails at start with a message naming what is missing.
5. The first start creates the tables. Open the domain, create an account with the invite code, and you are in.

## Things to know

- **One replica, and a short gap on every deploy.** A volume can be mounted by one instance, so a redeploy stops the old one before the new one starts. Saves compare a hash of the file against what the browser last saw, and that check only holds inside one process.
- **No email.** There is no verification email and no "forgot password" link. If someone forgets theirs, reset it from inside the service (below). Say so when you share the invite code.
- **Back up both stores.** Postgres holds the accounts; the volume holds every resume. Turn on backups for each in the Railway dashboard if your plan offers them.
- **Privacy.** When someone uses the AI, the text of their request and their resume goes to OpenCode and the model they chose. The sign-in screen says so.
- **Deleting an account** (from the account menu, with the password) removes the person's rows and their whole folder at once.

## Running the service: admin commands

Open a shell in the running service (`railway ssh`), where `DATABASE_URL`, the data folder and `RESUME_MODE` are already set:

```sh
node bin/resume.mjs user list
node bin/resume.mjs user create someone@example.com      # prints a random password once
node bin/resume.mjs user reset-password someone@example.com   # prints a new one once and signs them out everywhere
node bin/resume.mjs user disable someone@example.com     # blocks sign-in, ends sessions, deletes nothing
node bin/resume.mjs user enable someone@example.com
node bin/resume.mjs opencode check                       # per model: an effort probe, then one tiny request at its default effort
node bin/resume.mjs opencode check --all-efforts         # every effort level, with the reply's usage printed for each
```

No password is ever typed on a command line, so none ends up in a shell history.

## After the first deploy: two things to check

1. **Client address.** Sign in twice with a wrong password and look at the `login:ip:` rows in the `auth_attempts` table: the key should hold your own address. If it holds a Railway proxy address, raise `TRUST_PROXY_HOPS` until it does, or one person's failed attempts will count against everyone.
2. **AI.** Run `node bin/resume.mjs opencode check --all-efforts`. You can also run it on your own computer with only `OPENCODE_API_KEY` exported (it needs no database). It does two things the plain "did it answer" test cannot:
   - **Effort probe.** It sends each model one request with an effort no model has. `ok ... (the field is read)` means the gateway rejected it, so the effort picker does something. `WARN ... IGNORED` means the gateway accepted it anyway: the field name is wrong for that model and every effort level would behave the same.
   - **Usage.** Each level prints the provider's own `usage` object. Low and max should differ visibly in reasoning or output tokens; if they do not, effort is not reaching the model.
   A model that fails shows its status and message. The request fields are standard for each API but were written without the live key; `docs/decisions.md` lists what is unmeasured.

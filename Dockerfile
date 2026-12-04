# Resume Studio, hosted mode (one container: the app, headless Chromium for PDFs, poppler for the ATS check).
# Build: docker build -t resume-studio .   Railway builds this file automatically when it is present.

# ---- production dependencies only ------------------------------------------------------------------------------------
FROM node:24-bookworm-slim AS prod-deps
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# ---- the web app ----------------------------------------------------------------------------------------------------
FROM node:24-bookworm-slim AS web
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json vite.config.ts ./
COPY web ./web
COPY src ./src
RUN pnpm build:web

# ---- runtime ----------------------------------------------------------------------------------------------------------
FROM node:24-bookworm-slim
# chromium: PDF export.  poppler-utils: the ATS extraction check.  fonts: Helvetica/Arial/Times stand-ins and symbol glyphs.
# gosu + tini: start as root only long enough to fix the volume's owner, then run as the unprivileged `node` user.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium poppler-utils fonts-liberation fonts-dejavu-core gosu tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    RESUME_MODE=hosted \
    CHROME_PATH=/usr/bin/chromium \
    CHROME_NO_SANDBOX=1

WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY bin ./bin
COPY src ./src
COPY designs ./designs
COPY migrations ./migrations
COPY docs/format.md ./docs/format.md
COPY --from=web /app/dist/web ./dist/web
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# The app needs: DATABASE_URL, OPENCODE_API_KEY, SIGNUP_INVITE_CODE, and a volume (RAILWAY_VOLUME_MOUNT_PATH or RESUME_DATA_DIR).
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "bin/resume.mjs", "serve"]

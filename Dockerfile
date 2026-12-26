FROM node:22.24.0-bookworm-slim AS base
# Playwright's headless shell is pinned by its version and works on amd64 and arm64.
# Debian's own Chromium changes without notice, and its arm64 build has crashed on start.
ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/opt/browsers \
    CHROMIUM_BIN=/opt/browsers/headless-shell \
    HYPERFRAMES_BROWSER_PATH=/opt/browsers/headless-shell \
    HYPERFRAMES_NO_TELEMETRY=1 \
    HYPERFRAMES_NO_UPDATE_CHECK=1 \
    DO_NOT_TRACK=1
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg git make procps \
    fonts-inter fonts-liberation fonts-dejavu-core fonts-noto-core fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
RUN npx playwright-core install --with-deps chromium-headless-shell \
    && ln -s "$(find /opt/browsers -type f \( -name headless_shell -o -name chrome-headless-shell \) | head -1)" /opt/browsers/headless-shell \
    && /opt/browsers/headless-shell --version \
    && rm -rf /var/lib/apt/lists/*

# For skills with Python scripts, such as the mascot skill. venv lets a workspace add its own packages.
ARG WITH_PYTHON=true
RUN if [ "$WITH_PYTHON" = true ]; then \
      apt-get update && apt-get install -y --no-install-recommends python3 python3-venv \
      && python3 -m venv /opt/python \
      && /opt/python/bin/pip install --no-cache-dir numpy==2.2.6 opencv-python-headless==4.12.0.88 Pillow==12.0.0 \
      && rm -rf /var/lib/apt/lists/*; fi

# Remotion needs a paid licence in for-profit organisations with more than 3 employees: https://remotion.dev/license
ARG WITH_REMOTION=true
ARG REMOTION_VERSION=4.0.551
RUN if [ "$WITH_REMOTION" = true ]; then \
      mkdir -p /opt/remotion && cd /opt/remotion && npm init -y > /dev/null \
      && npm install --save-exact --no-audit --no-fund react@19.2.7 react-dom@19.2.7 remotion@$REMOTION_VERSION \
        $(for name in cli captions effects fonts gif google-fonts layout-utils media media-utils motion-blur noise paths shapes transitions; \
          do echo "@remotion/$name@$REMOTION_VERSION"; done) \
      && npm cache clean --force; fi

# `npx hyperframes` in a workspace then uses this version instead of downloading one.
RUN ln -s /app/node_modules/.bin/hyperframes /usr/local/bin/hyperframes

COPY scripts ./scripts
RUN node scripts/vendor-skills.mjs /opt/skills
RUN HOME=/opt/home-seed node scripts/warm-fonts.mjs && chmod -R a+rX /opt/home-seed

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev && npm cache clean --force
COPY docker-entrypoint.sh ./

RUN mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production \
    PATH=/opt/python/bin:$PATH \
    REMOTION_DIR=/opt/remotion \
    HOME=/tmp/home \
    TMPDIR=/data/tmp \
    MCP_TRANSPORT=http \
    HOST=0.0.0.0 \
    PORT=3333 \
    VIDEO_SKILLS_DATA_DIR=/data \
    BUNDLED_SKILLS_DIR=/opt/skills

EXPOSE 3333
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["./docker-entrypoint.sh"]

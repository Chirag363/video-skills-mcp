FROM node:22-bookworm-slim AS base

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium \
    CHROMIUM_BIN=/usr/bin/chromium \
    FFMPEG_BIN=/usr/bin/ffmpeg \
    FFPROBE_BIN=/usr/bin/ffprobe \
    DISABLE_TELEMETRY=1 \
    DO_NOT_TRACK=1

# Install FFmpeg, Chromium, Git, and high-quality fonts for deterministic video rendering
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    ffmpeg \
    git \
    chromium \
    fonts-inter \
    fonts-liberation \
    fonts-dejavu-core \
    fonts-noto-core \
    fonts-noto-color-emoji \
    libnss3 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libasound2 \
    && rm -rf /var/lib/apt/lists/*

# Pre-install Playwright JS package + skills CLI globally so html-playwright and npx skills work fast
RUN npm install -g playwright skills @remotion/cli

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Persistent storage for dynamically installed skills, workspaces, and rendered MP4s
RUN mkdir -p /data && chown -R node:node /data /app
USER node

ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    HOST=0.0.0.0 \
    PORT=3333 \
    VIDEO_SKILLS_DATA_DIR=/data \
    MAX_CONCURRENT_RENDERS=1 \
    REMOTION_CONCURRENCY=1 \
    FFMPEG_THREADS=2 \
    CHROMIUM_RENDERER_MAX_HEAP_MB=512 \
    MCP_SESSION_IDLE_TTL_MS=1800000

EXPOSE 3333
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3333/health || exit 1

ENTRYPOINT ["node", "--max-old-space-size=256", "dist/index.js"]

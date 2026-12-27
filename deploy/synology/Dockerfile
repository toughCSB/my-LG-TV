# syntax=docker/dockerfile:1
ARG BASE=node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
FROM ${BASE} AS deps
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-bin-links --no-audit --no-fund \
 && mkdir /webos \
 && sdk=node_modules/@webos-tools/cli/files/templates/tv-sdk-templates/bootplate-web/webOSTVjs-1.2.13 \
 && cp "$sdk/webOSTV.js" "$sdk/LICENSE-2.0.txt" /webos/ \
 && npm prune --omit=dev --ignore-scripts --no-bin-links --no-audit --no-fund

FROM ${BASE}
LABEL org.opencontainers.image.source="https://github.com/toughCSB/my-LG-TV" \
      org.opencontainers.image.title="MyTV Manager" \
      org.opencontainers.image.version="0.4.19"
WORKDIR /app
ENV NODE_ENV=production PORT=4381 TV_CONTROL=observe
COPY --from=deps /build/node_modules ./node_modules/
COPY --from=deps /webos/ ./node_modules/@webos-tools/cli/files/templates/tv-sdk-templates/bootplate-web/webOSTVjs-1.2.13/
COPY package.json package-lock.json ./
COPY server/ ./server/
COPY scripts/parents.js scripts/scenes.js scripts/tv-icons.js ./scripts/
COPY tv/ ./tv/
COPY web/ ./web/
RUN mkdir -p /app/.local/home /media/21.MOVIE "/media/22.한국 드라마" "/media/23.해외 드라마" /media/24.TV \
 && chown node:node /app/.local/home && chmod 700 /app/.local/home
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:4381/',{signal:AbortSignal.timeout(3000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","server/main.js"]

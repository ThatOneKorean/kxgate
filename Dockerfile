FROM node:26-alpine

# Set by CI: the exact build (e.g. 0.2.0 or 0.2.0-dev.ab12cd3) and its commit.
ARG VERSION=""
ARG REVISION=""

LABEL org.opencontainers.image.title="KXGate" \
      org.opencontainers.image.description="Modern web console for Raritan KX II / Dominion LX KVM switches" \
      org.opencontainers.image.source="https://github.com/ThatOneKorean/kxgate" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
RUN mkdir -p /app/data && chown node:node /app/data
ENV LISTEN_HOST=0.0.0.0 LISTEN_PORT=8080 DATA_DIR=/app/data \
    KXGATE_VERSION=$VERSION KXGATE_REVISION=$REVISION
VOLUME /app/data
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/api/info || exit 1
CMD ["node", "src/server.js"]

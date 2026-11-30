FROM node:22-alpine

WORKDIR /app

COPY package.json server.js ./
COPY lib ./lib
COPY public ./public

ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/var/data/apk-vault/data
ENV STORAGE_DIR=/var/data/apk-vault/storage

RUN mkdir -p /var/data/apk-vault/data /var/data/apk-vault/storage/.tmp

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]

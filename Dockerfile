# Print Manager: the web app plus a small Node server that prints straight to an IPP printer.
# No npm dependencies, so there is nothing to install or build.
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    PUBLIC_DIR=/app/public \
    DATA_DIR=/data

WORKDIR /app
COPY server/ ./server/
COPY index.html app.js printer.js icons.js style.css theme.css sw.js manifest.webmanifest ./public/
COPY icons/ ./public/icons/

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1

CMD ["node", "server/server.js"]

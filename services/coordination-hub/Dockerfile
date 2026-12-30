FROM node:24-slim

WORKDIR /app
COPY package.json ./
COPY src ./src

ENV HOST=0.0.0.0
ENV PORT=8787
ENV DATA_PATH=/data/hub.sqlite
ENV ALLOW_HTTP_ORIGIN=true

VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "src/server.mjs"]

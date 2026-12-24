FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY scripts/fetch-data.mjs ./scripts/fetch-data.mjs
RUN apk add --no-cache unzip && npm run data && mkdir storage && chown node:node storage
USER node
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/app/storage/twiggy.sqlite
EXPOSE 3000
CMD ["node", "src/server.mjs"]

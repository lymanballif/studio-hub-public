FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY studio-control-plane/package.json studio-control-plane/package-lock.json ./
RUN npm ci
COPY studio-control-plane/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4181 RADISH_DB_PATH=/data/studio.sqlite
WORKDIR /app
COPY --from=build /app ./
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 4181
CMD ["npm", "start"]

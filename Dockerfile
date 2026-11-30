FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    PORT=8790 \
    HOST=0.0.0.0 \
    FIRSTROLE_DB_PATH=/data/firstrole.sqlite \
    FIRSTROLE_STAFF_IDS=deployment-staff-disabled
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/server ./server
COPY --from=build /app/config ./config
COPY --from=build /app/drizzle ./drizzle
RUN mkdir -p /data /app/.local && chown -R node:node /data /app
USER node
EXPOSE 8790
CMD ["npm", "run", "local:engine"]

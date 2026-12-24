FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/server/package.json packages/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8787 DATABASE_PATH=/data/auction.sqlite WEB_DIR=/app/web
COPY --from=build /app/node_modules/ws ./node_modules/ws
COPY --from=build /app/packages/server/dist/index.js ./server.mjs
COPY --from=build /app/apps/web/dist ./web
RUN mkdir /data && chown node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.mjs"]

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22-alpine
# git runs the repository work, openssh-client serves SSH clone URLs through the forwarded agent.
# safe.directory: the workspace is a bind mount whose owner differs from the container user;
# the /* prefix form needs git 2.46 or newer.
RUN apk add --no-cache git openssh-client \
 && git config --system --add safe.directory '/workspace/*' \
 && git config --system --add safe.directory /workspace
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY scripts/doctor.js scripts/rebase-editor.js ./scripts/
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4317 LAZYGIT_UI_ROOT=/workspace
USER node
EXPOSE 4317
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/index.js"]

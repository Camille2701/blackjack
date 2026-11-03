# Image du client Angular servi par Nginx. Contexte de build : la racine du monorepo.
# docker build -f apps/client/Dockerfile .

# --- Étape 1 : compilation ---
FROM node:26-slim AS build
RUN npm install -g pnpm@10.23.0
ENV NG_CLI_ANALYTICS=false
WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/client/package.json apps/client/
RUN pnpm install --frozen-lockfile --filter client...

COPY packages/shared packages/shared
COPY apps/client apps/client

# @blackjack/shared en premier : le client importe son dist/.
RUN pnpm --filter @blackjack/shared build \
 && pnpm --filter client build

# --- Étape 2 : Nginx sert les fichiers statiques et redirige /ws vers le serveur ---
FROM nginx:stable-alpine AS runtime
COPY apps/client/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/client/dist/client/browser /usr/share/nginx/html
EXPOSE 80

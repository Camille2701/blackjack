# Image du serveur NestJS. Contexte de build : la racine du monorepo.
# docker build -f apps/server/Dockerfile .

# --- Étape 1 : compilation (Debian/glibc pour les binaires natifs de l'outillage) ---
FROM node:26-slim AS build
RUN npm install -g pnpm@10.23.0
WORKDIR /repo

# Manifests d'abord : la couche d'installation reste en cache tant qu'ils ne changent pas.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --filter server...

COPY packages/shared packages/shared
COPY apps/server apps/server

# @blackjack/shared en premier : le serveur importe son dist/.
RUN pnpm --filter @blackjack/shared build \
 && pnpm --filter server build \
 && pnpm --filter server deploy --prod --legacy /out

# --- Étape 2 : exécution, dépendances de production seulement ---
FROM node:26-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
COPY --from=build --chown=node:node /repo/apps/server/dist ./dist
USER node
EXPOSE 2728
CMD ["node", "dist/main.js"]

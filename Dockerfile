# Bun only: tsc compiles, Bun runs. No Node binary anywhere in the image.
FROM oven/bun:1-debian AS build
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN rm -f .env && bun run build

# Install runtime dependencies only so dev tools (typescript, oxlint, prettier,
# @nestjs/cli, @types/*) are not copied into the production image.
FROM oven/bun:1-debian AS prod-deps
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1-debian
WORKDIR /app

# ffmpeg converts supporter profile videos; prlimit comes from util-linux, nice from coreutils.
# curl backs Coolify's HTTP healthcheck, which runs inside the container.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg util-linux coreutils curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
# Migrations run from source (`bun scripts/migrate.ts`), so the TS sources and the
# tsconfig that enables decorator metadata ship with the image.
COPY --from=build /app/src ./src
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/data-source.ts ./data-source.ts
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/bun.lock ./bun.lock

CMD ["bun", "dist/src/main.js"]

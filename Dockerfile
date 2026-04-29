# Worker-only Dockerfile for Fly.io / Railway / VPS deploy of the arb stack.
# The Next.js app deploys via Vercel — do NOT use this Dockerfile for that.

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --include=dev --no-audit --no-fund

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY lib ./lib
COPY scripts ./scripts

# Healthcheck: emit a heartbeat line every 30s. Fly's HTTP checker won't help
# us here; we rely on log activity instead.
CMD ["npm", "run", "arb:worker"]

# The frontend image under the name Coolify asks for by default. The
# definition, with its reasons, is Dockerfile.frontend: these are the same
# instructions (src/test/ci/frontendDockerfiles.test.ts holds them together).

# ── Frontend Build ──────────────────────────────────────────
FROM node:24.22-alpine AS build
WORKDIR /app

RUN for i in 1 2 3; do \
      apk add --no-cache zip && exit 0; \
      echo "apk add zip failed (attempt $i), retrying"; sleep 5; \
    done; \
    sed -i 's#https\?://dl-cdn.alpinelinux.org#https://mirror.leaseweb.com#' /etc/apk/repositories && \
    apk add --no-cache zip

COPY package.json bun.lockb* package-lock.json* ./
RUN npm install --ignore-scripts

COPY . .

ARG VITE_API_BASE_URL
ARG VITE_BRAND

ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ENV VITE_BRAND=$VITE_BRAND

RUN npm run build

RUN test -f /app/dist/widget/widget-manifest.json || (echo "❌ widget-manifest.json missing from build output" && ls -la /app/dist/widget/ && exit 1)
RUN echo "✅ widget assets:" && ls -la /app/dist/widget/
RUN node scripts/build/assertDist.mjs /app/dist

# ── Serve with nginx ───────────────────────────────────────
FROM nginx:alpine

RUN apk add --no-cache gettext

COPY --from=build /app/dist /usr/share/nginx/html

COPY nginx.conf.template /etc/nginx/templates/default.conf.template

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

RUN test -f /usr/share/nginx/html/widget/widget-manifest.json || (echo "❌ widget-manifest.json missing in nginx image" && exit 1)

EXPOSE 80

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD []

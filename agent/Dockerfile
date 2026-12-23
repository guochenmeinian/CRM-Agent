FROM python:3.12-slim-bookworm AS python
COPY requirements-react.txt /tmp/requirements-react.txt
RUN pip install --no-cache-dir --disable-pip-version-check -r /tmp/requirements-react.txt

RUN pip install --no-cache-dir tenacity==9.0.0 openai==1.78.1
FROM node:24-bookworm-slim AS base
COPY --from=python /usr/local/ /usr/local/
RUN apt-get update && apt-get install -y --no-install-recommends libsqlite3-0 libexpat1 libgomp1 ca-certificates libffi8 libbz2-1.0 liblzma5 libreadline8 libuuid1 && rm -rf /var/lib/apt/lists/*
RUN LITELLM_LOCAL_MODEL_COST_MAP=True python3 -c 'import sqlite3, simple_salesforce, pandas, litellm, together, tenacity'
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
FROM base AS build
COPY tsconfig.json tsconfig.test.json ./
COPY scripts ./scripts
COPY prompts ./prompts
COPY src ./src
COPY test ./test
RUN npm run build

FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8000 OA_DATA_DIR=/data
COPY --from=build /app/dist ./dist
COPY scripts ./scripts
COPY prompts ./prompts
USER node
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]

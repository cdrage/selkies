# Single stage: run Vite dev server in container
FROM node:20-bookworm-slim
WORKDIR /app

# Force Rollup to use JS fallback (avoid native binary resolution)
ENV ROLLUP_SKIP_NODE_JS_NATIVE=true \
    ROLLUP_DISABLE_NATIVE=true

# Install dependencies without host lockfile to avoid platform-mismatch
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copy source
COPY . .

EXPOSE 5173

# Run Vite dev server only; dev middleware serves API endpoints and persists to server/data.json
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173", "--strictPort"]

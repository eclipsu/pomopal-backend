# --- build: full deps, compile TypeScript, then drop devDependencies ---
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && test -f dist/main.js && npm prune --omit=dev

# --- runtime: only what `node dist/main` needs ---
FROM node:20-alpine
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
EXPOSE 8000
CMD ["node", "dist/main"]

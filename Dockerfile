# --- build: full deps, compile TypeScript, then drop devDependencies ---
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && test -f dist/main.js && npm prune --omit=dev
# NSFW check: keep only what Node loads. nsfwjs ships three models (we use
# MobileNetV2) and tfjs ships browser bundles + source maps we never touch.
# Saves ~200 MB per image pull on the Lightsail box.
RUN rm -rf node_modules/nsfwjs/dist/models/inception_v3 \
           node_modules/nsfwjs/dist/models/mobilenet_v2_mid \
           node_modules/nsfwjs/dist/browser \
 && find node_modules/@tensorflow node_modules/nsfwjs -name '*.map' -delete \
 && find node_modules/@tensorflow -path '*/dist/*' \
      \( -name '*.min.js' -o -name '*.es2017.js' -o -name '*.fesm.js' \) -delete \
 && rm -f node_modules/@tensorflow/tfjs/dist/tf.js \
 && test -f node_modules/nsfwjs/dist/models/mobilenet_v2/group1-shard1of1.min.js \
 && test -f dist/images/nsfw.worker.js

# --- runtime: only what `node dist/main` needs ---
FROM node:20-alpine
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
EXPOSE 8000
CMD ["node", "dist/main"]

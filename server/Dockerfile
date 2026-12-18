FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
COPY src/ src/
ENV NODE_ENV=production BIND=0.0.0.0
USER node
EXPOSE 8080
CMD ["node", "src/main.ts"]

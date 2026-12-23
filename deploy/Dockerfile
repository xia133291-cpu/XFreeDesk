FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json tsconfig.server.json ./
COPY src/server ./src/server
COPY src/shared ./src/shared
RUN npm install --omit=dev --ignore-scripts && npm install -D typescript @types/node @types/ws @types/nodemailer @types/qrcode --ignore-scripts
RUN npx tsc -p tsconfig.server.json

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=9420
ENV DATA_DIR=/data
COPY package.json ./
RUN npm install --omit=dev --ignore-scripts
COPY --from=builder /app/dist ./dist
VOLUME ["/data"]
EXPOSE 9420
CMD ["node", "dist/server/signaling.js"]

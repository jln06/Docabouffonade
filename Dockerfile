FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js push.js fcm.js updates.js ranking.js statistics.js app.js sw.js index.html styles.css manifest.webmanifest icon-192.png icon-512.png ./
EXPOSE 4173
CMD ["node", "server.js"]

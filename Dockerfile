FROM node:22-alpine
WORKDIR /app
COPY server.js ranking.js statistics.js app.js index.html styles.css ./
EXPOSE 4173
CMD ["node", "server.js"]

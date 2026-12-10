FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node server.js package.json ./
COPY --chown=node:node public ./public
USER node
ENV NODE_ENV=production
CMD ["node","server.js"]

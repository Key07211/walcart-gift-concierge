# The Gift Concierge container (step 12). Built from the staged folder: npm run stage, then .deploy/ is the build context.
FROM node:26-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DB_FILE=/tmp/gift-concierge/concierge.sqlite \
    QUESTIONNAIRE_FILE=questionnaire_config.json
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
# Runs as the image's unprivileged user; the database lives in /tmp (emptied on every restart or redeploy).
USER node
EXPOSE 8080
CMD ["node", "server/index.mjs"]

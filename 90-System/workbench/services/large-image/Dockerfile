FROM node:22-bookworm-slim@sha256:4b150b48b4116e2a22f2c39cc27025fbf4f153e2078fd3b14d159fdb5c7279da
WORKDIR /app
# Context is generated from pinned local packages and reviewed service files.
COPY --chown=node:node server.mjs runner.mjs preview.mjs ./
COPY --chown=node:node node_modules/ ./node_modules/
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]

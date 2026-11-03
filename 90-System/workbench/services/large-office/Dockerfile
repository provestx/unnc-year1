FROM node:22-bookworm-slim@sha256:4b150b48b4116e2a22f2c39cc27025fbf4f153e2078fd3b14d159fdb5c7279da
WORKDIR /app
# office-parser.mjs is built from the checked-out parser into an isolated build
# context; never use a user's upload directory as a Docker build context.
COPY --chown=node:node server.mjs runner.mjs office-parser.mjs ./
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]

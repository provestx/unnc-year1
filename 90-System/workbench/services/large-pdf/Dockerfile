FROM node:22-bookworm-slim@sha256:4b150b48b4116e2a22f2c39cc27025fbf4f153e2078fd3b14d159fdb5c7279da
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils=22.12.0-2+deb12u3 poppler-data=0.4.12-1 fonts-noto-cjk=1:20220127+repack1-1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chown=node:node server.mjs ./server.mjs
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "server.mjs"]

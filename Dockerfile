FROM node:lts-alpine

WORKDIR /app

# Install dependencies from the lockfile without running scripts
COPY package*.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

# Run the built file directly so stdout carries only MCP JSON-RPC
CMD ["node", "build/index.js"]

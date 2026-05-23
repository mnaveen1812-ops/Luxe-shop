FROM node:18-bullseye-slim
WORKDIR /usr/src/app

# install build deps for native modules
RUN apt-get update && apt-get install -y build-essential python3 git --no-install-recommends && rm -rf /var/lib/apt/lists/*

# install deps
COPY package.json package-lock.json* ./
RUN npm ci --only=production || npm install --production

# copy app
COPY . .

EXPOSE 4242

CMD ["node", "server.js"]

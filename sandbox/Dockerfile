FROM node:22-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends git ripgrep python3 jq && rm -rf /var/lib/apt/lists/*
RUN npm install -g @earendil-works/pi-coding-agent@1.8.0
RUN useradd -m -s /bin/bash dev
USER dev
WORKDIR /work
CMD ["bash"]

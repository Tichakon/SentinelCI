FROM node:22-alpine

RUN apk add --no-cache git openssh-client

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/db/package.json packages/db/
COPY packages/pipeline-core/package.json packages/pipeline-core/
COPY packages/report-summary/package.json packages/report-summary/
COPY apps/worker/package.json apps/worker/

RUN npm ci --workspace=@scanner/worker --workspace=@scanner/db --workspace=@scanner/pipeline-core --workspace=@scanner/report-summary --include-workspace-root

COPY packages/db packages/db
COPY packages/pipeline-core packages/pipeline-core
COPY packages/report-summary packages/report-summary
COPY apps/worker apps/worker

RUN mkdir -p /app/artifacts /tmp/scanner-workspaces

CMD ["npx", "--workspace=@scanner/worker", "tsx", "src/index.ts"]

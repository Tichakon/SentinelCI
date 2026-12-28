FROM node:22-alpine

RUN apk add --no-cache git openssh-client

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/db/package.json packages/db/
COPY packages/pipeline-core/package.json packages/pipeline-core/
COPY packages/report-summary/package.json packages/report-summary/
COPY apps/api/package.json apps/api/

RUN npm ci --workspace=@scanner/api --workspace=@scanner/db --workspace=@scanner/pipeline-core --workspace=@scanner/report-summary --include-workspace-root

COPY packages/db packages/db
COPY packages/pipeline-core packages/pipeline-core
COPY packages/report-summary packages/report-summary
COPY apps/api apps/api

EXPOSE 4000

CMD ["npx", "--workspace=@scanner/api", "tsx", "src/server.ts"]

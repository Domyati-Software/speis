FROM node:26-slim AS web
WORKDIR /src/frontend
RUN npm install --global pnpm@12
COPY shared/ /src/shared/
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
ARG SITE_URL
RUN pnpm build

FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY backend/pyproject.toml backend/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-install-project
# The rapidocr wheel ships its models, and it downloads any that are missing on first use. Read
# a blank image once, so a missing model is fetched here and never by the running server.
RUN .venv/bin/python -c "from PIL import Image; from rapidocr import RapidOCR; RapidOCR()(Image.new('RGB', (64, 32), 'white'))"
COPY backend/ ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev
# uv compiles only the installed packages. The server cannot write to /app, so compile our own
# code and migrations here, or every start compiles them again.
RUN .venv/bin/python -m compileall -q src migrations
COPY --from=web /src/frontend/dist/client ./static
RUN useradd --system --no-create-home --uid 10001 speis
USER speis
ENV PATH="/app/.venv/bin:$PATH" LITESTAR_APP=speis.app:create_app
EXPOSE 8000
HEALTHCHECK CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/api/health')"
CMD ["sh", "-c", "alembic upgrade head && litestar speis sync-foods && litestar run --host 0.0.0.0 --port 8000"]

# XOclip: one image with the web server, the clip pipeline and ffmpeg.
FROM python:3.11-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates bzip2 fonts-noto-core fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*
# yt-dlp needs a JavaScript runtime for YouTube
COPY --from=denoland/deno:bin /deno /usr/local/bin/deno

WORKDIR /app
# The API and worker requirement files too, not just the root one. Without them the image could start the studio but not the
# SaaS API, and every API test failed on a missing import (`boto3`, `psycopg_pool`, `jwt`) rather than on anything to do with
# the code. The API suite is part of what this image has to be able to check.
COPY requirements.txt ./requirements.txt
COPY saas/api/requirements.txt ./requirements.api.txt
COPY saas/workers/requirements.txt ./requirements.workers.txt
RUN pip install --no-cache-dir -r requirements.txt -r requirements.api.txt -r requirements.workers.txt
COPY studio studio
COPY web web

ENV XOCLIP_DATA=/data \
    XOCLIP_HOST=0.0.0.0 \
    XOCLIP_PORT=8765 \
    XOCLIP_TRUST_PROXY=1 \
    PYTHONUNBUFFERED=1
VOLUME /data
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/healthz', timeout=4)"
# the first start downloads the speech model into /data/models by itself (about 480 MB)
CMD ["python", "-m", "studio.server"]

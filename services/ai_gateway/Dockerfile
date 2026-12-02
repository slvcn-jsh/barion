FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 BARION_ENV=production BARION_AI_AUTH_MODE=supabase
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr && rm -rf /var/lib/apt/lists/*
COPY services/ai_gateway/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
# Gateway evaluation/authentication require sibling packages and JSON contracts.
COPY --chown=10001:10001 services/ /app/services/
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.getenv(\"PORT\", \"8080\")}/v1/health', timeout=3)"]
CMD ["sh", "-c", "exec python -m uvicorn services.ai_gateway.main:app --host 0.0.0.0 --port ${PORT:-8080}"]

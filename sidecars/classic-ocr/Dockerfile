FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PADDLE_DEVICE=cpu \
    MAX_CONCURRENCY=1 \
    MAX_PAGES_PER_REQUEST=8 \
    OCR_PAGE_SCALE=2 \
    USE_TABLE_RECOGNITION=true \
    USE_FORMULA_RECOGNITION=false

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libgl1 \
        libglib2.0-0 \
        libgomp1 \
        libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY app.py engine.py markdown.py ./

EXPOSE 8081

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8081", "--workers", "1"]
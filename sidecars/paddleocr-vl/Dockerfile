FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PADDLE_DEVICE=cpu \
    MAX_CONCURRENCY=1 \
    MAX_PAGES_PER_REQUEST=4 \
    OCR_PAGE_SCALE=2 \
    VL_REC_BACKEND=llama-cpp-server \
    VL_REC_SERVER_URL=http://host.docker.internal:8080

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

EXPOSE 8082

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8082", "--workers", "1"]
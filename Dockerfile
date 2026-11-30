FROM python:3.10-slim

# Install system dependencies including espeak-ng for phonemization
RUN apt-get update && apt-get install -y --no-install-recommends \
    espeak-ng \
    build-essential \
    curl \
    git \
    && rm -rf /var/lib/apt/lists/*

# Set working directory
WORKDIR /app

# Copy requirements and install python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy server script
COPY kokoro_server.py .

# Expose Hugging Face Spaces default port
EXPOSE 7860

# Run uvicorn on 0.0.0.0 and port 7860 (or $PORT)
CMD ["python3", "-c", "import os, uvicorn; port = int(os.environ.get('PORT', 7860)); uvicorn.run('kokoro_server:app', host='0.0.0.0', port=port)"]

"""
ChitraVani Studio — Kokoro Hindi TTS FastAPI Microservice
Requirements:
1. Python 3.10+ with torch, kokoro>=0.9.4, soundfile, fastapi, uvicorn
2. System dependency: espeak-ng
3. Run: uvicorn kokoro_server:app --host 0.0.0.0 --port 8880
"""

from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel
from kokoro import KPipeline
import soundfile as sf
import io
import torch

app = FastAPI(title="ChitraVani Kokoro Hindi TTS Service", version="1.0.0")

# Initialize KPipeline for Hindi (lang_code='h')
try:
    pipeline = KPipeline(lang_code='h')
except Exception as e:
    print(f"Warning: KPipeline init failed: {e}")
    pipeline = None

VERIFIED_HINDI_VOICES = ["hf_alpha", "hf_beta", "hm_omega", "hm_psi"]

class SpeechRequest(BaseModel):
    model: str = "kokoro"
    input: str
    voice: str = "hf_alpha"
    lang_code: str = "h"
    response_format: str = "wav"

@app.get("/health")
def health_check():
    return {
        "status": "healthy" if pipeline is not None else "degraded",
        "model": "kokoro-tts",
        "lang_code": "h",
        "pipeline_loaded": pipeline is not None
    }

@app.get("/v1/voices")
def list_voices():
    return {
        "voices": [
            {"voice_id": v, "name": f"Hindi Studio Voice ({v})", "lang_code": "h"}
            for v in VERIFIED_HINDI_VOICES
        ]
    }

@app.post("/v1/audio/speech")
def generate_speech(req: SpeechRequest):
    if pipeline is None:
        raise HTTPException(status_code=503, detail="Kokoro KPipeline not initialized on server.")
    
    voice_id = req.voice if req.voice in VERIFIED_HINDI_VOICES else "hf_alpha"
    
    try:
        generator = pipeline(req.input, voice=voice_id, speed=1.0)
        audio_chunks = []
        sample_rate = 24000
        
        for i, (gs, ps, audio) in enumerate(generator):
            if audio is not None and len(audio) > 0:
                audio_chunks.append(audio)
        
        if not audio_chunks:
            raise HTTPException(status_code=500, detail="Kokoro generated empty audio output.")
        
        import numpy as np
        full_audio = np.concatenate(audio_chunks)
        
        buf = io.BytesIO()
        sf.write(buf, full_audio, sample_rate, format='WAV')
        buf.seek(0)
        
        return Response(content=buf.read(), media_type="audio/wav")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8880)

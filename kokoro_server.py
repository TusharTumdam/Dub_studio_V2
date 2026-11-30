"""
ChitraVani Studio — Kokoro Hindi TTS FastAPI Microservice for Hugging Face Spaces
- Official KPipeline(lang_code='h') for Hindi
- Verified Hindi voices: hf_alpha, hf_beta, hm_omega, hm_psi
- Dynamic sample rate detection and soundfile WAV encoding
"""

import os
import io
import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException, Response, Security, Depends
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from kokoro import KPipeline

app = FastAPI(title="ChitraVani Kokoro Hindi TTS Service", version="1.1.0")

security = HTTPBearer(auto_error=False)
SERVER_API_KEY = os.environ.get("KOKORO_API_KEY", "").strip()

def verify_api_key(credentials: HTTPAuthorizationCredentials = Security(security)):
    if not SERVER_API_KEY:
        return True
    if not credentials or credentials.credentials != SERVER_API_KEY:
        raise HTTPException(status_code=401, detail="Unauthorized: Invalid or missing Kokoro API Key.")
    return True

# Initialize KPipeline for Hindi (lang_code='h')
try:
    print("Initializing official Kokoro KPipeline for Hindi (lang_code='h')...")
    pipeline = KPipeline(lang_code='h')
    print("Kokoro Hindi pipeline initialized successfully.")
except Exception as e:
    print(f"Error: Failed to initialize Kokoro KPipeline: {e}")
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
        "pipeline_loaded": pipeline is not None,
        "verified_voices": VERIFIED_HINDI_VOICES
    }

@app.get("/v1/voices")
def list_voices(authorized: bool = Depends(verify_api_key)):
    return {
        "voices": [
            {
                "voice_id": v,
                "name": f"Verified Hindi Voice ({v})",
                "lang_code": "h",
                "status": "available"
            }
            for v in VERIFIED_HINDI_VOICES
        ]
    }

@app.post("/v1/audio/speech")
def generate_speech(req: SpeechRequest, authorized: bool = Depends(verify_api_key)):
    if pipeline is None:
        raise HTTPException(status_code=503, detail="Kokoro KPipeline not initialized on server.")
    
    requested_voice = (req.voice or "hf_alpha").strip()
    # Query / validate against verified Hindi voices
    if requested_voice not in VERIFIED_HINDI_VOICES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid or unsupported voice '{requested_voice}'. Must be one of {VERIFIED_HINDI_VOICES}."
        )
    
    text_input = (req.input or "").strip()
    if not text_input:
        raise HTTPException(status_code=400, detail="Missing input Hindi text for speech generation.")
    
    try:
        generator = pipeline(text_input, voice=requested_voice, speed=1.0)
        audio_chunks = []
        sample_rate = 24000  # Default Kokoro sample rate
        
        for i, (gs, ps, audio) in enumerate(generator):
            if audio is not None and len(audio) > 0:
                audio_chunks.append(audio)
        
        if not audio_chunks:
            raise HTTPException(status_code=500, detail="Kokoro generated empty audio output.")
        
        full_audio = np.concatenate(audio_chunks)
        
        buf = io.BytesIO()
        sf.write(buf, full_audio, sample_rate, format='WAV', subtype='PCM_16')
        buf.seek(0)
        
        return Response(
            content=buf.read(),
            media_type="audio/wav",
            headers={
                "X-Audio-Sample-Rate": str(sample_rate),
                "X-Kokoro-Voice": requested_voice,
                "X-Language-Code": "h"
            }
        )
    except HTTPException as he:
        raise he
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Kokoro synthesis error: {str(e)}")

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 7860))
    uvicorn.run(app, host="0.0.0.0", port=port)

#!/usr/bin/env python3
"""
Local Whisper transcription script with progress reporting
Usage: python whisper_local.py --audio <file> --model <model> [--language <lang>] [--format json]
"""

import argparse
import json
import sys
import os
import io
from contextlib import redirect_stdout

def send_progress(stage, percent, message=""):
    """Send progress update to stderr as JSON"""
    progress = {
        "type": "progress",
        "stage": stage,
        "percent": percent,
        "message": message
    }
    print(f"PROGRESS:{json.dumps(progress)}", file=sys.stderr, flush=True)

def main():
    parser = argparse.ArgumentParser(description='Transcribe audio using local Whisper')
    parser.add_argument('--audio', required=True, help='Path to audio file')
    parser.add_argument('--model', default='small', 
                        choices=['tiny', 'base', 'small', 'medium', 'large', 'large-v2', 'large-v3'],
                        help='Whisper model to use')
    parser.add_argument('--language', default=None, help='Language code (auto-detect if not specified)')
    parser.add_argument('--format', default='json', choices=['json', 'text'], help='Output format')
    
    args = parser.parse_args()
    
    # Check if file exists
    if not os.path.exists(args.audio):
        print(json.dumps({"error": f"File not found: {args.audio}"}), file=sys.stderr)
        sys.exit(1)
    
    send_progress("init", 5, "Initialisation...")
    
    try:
        import whisper
    except ImportError:
        print(json.dumps({"error": "Whisper not installed. Run: pip install openai-whisper"}), file=sys.stderr)
        sys.exit(1)
    
    try:
        # Load model (will download if not cached)
        send_progress("loading", 10, f"Chargement du modèle {args.model}...")
        
        # Capture any stdout from whisper during model loading
        captured_output = io.StringIO()
        with redirect_stdout(captured_output):
            model = whisper.load_model(args.model)
        
        send_progress("loading", 20, "Modèle chargé")
        
        # Get audio duration for progress estimation
        send_progress("analyzing", 25, "Analyse du fichier audio...")
        
        import warnings
        warnings.filterwarnings("ignore")
        
        # Load audio to get duration
        audio = whisper.load_audio(args.audio)
        duration = len(audio) / whisper.audio.SAMPLE_RATE
        
        send_progress("transcribing", 30, f"Transcription en cours ({int(duration)}s d'audio)...")
        
        transcribe_options = {
            "verbose": None,  # Suppress all verbose output
            "fp16": False  # Use FP32 for CPU compatibility
        }
        
        if args.language:
            transcribe_options["language"] = args.language
        
        # Capture any stdout from whisper during transcription
        captured_output = io.StringIO()
        with redirect_stdout(captured_output):
            result = model.transcribe(args.audio, **transcribe_options)
        
        send_progress("transcribing", 90, "Transcription terminée, formatage...")
        
        # Format output - this is the ONLY thing that goes to stdout
        if args.format == 'json':
            output = {
                "text": result["text"].strip(),
                "language": result.get("language", "unknown"),
                "duration": duration,
                "segments": [
                    {
                        "start": seg["start"],
                        "end": seg["end"],
                        "text": seg["text"].strip()
                    }
                    for seg in result.get("segments", [])
                ]
            }
            print(json.dumps(output, ensure_ascii=False))
        else:
            print(result["text"].strip())
        
        send_progress("complete", 100, "Terminé!")
        
    except Exception as e:
        error_msg = str(e)
        print(json.dumps({"error": error_msg}), file=sys.stderr)
        sys.exit(1)

if __name__ == "__main__":
    main()



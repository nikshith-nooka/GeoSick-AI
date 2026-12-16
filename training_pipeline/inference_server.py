#!/usr/bin/env python3
"""
Optional local server for the 10-class environment model in checkpoints/.
It listens on this machine only and has no authentication: do not expose it.
"""

import os
import re
import json
import time
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse
from continuous_flywheel import flywheel

import io
import base64
import torch
from PIL import Image
from torchvision import transforms
import train_environmental_model

PORT = int(os.environ.get("PORT", 5055))
# Browser origins that may call this server: local pages only
LOCAL_ORIGIN = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$")
MAX_BODY_BYTES = 20 * 1024 * 1024

# Same steps as data_transforms_val in train_environmental_model.py
PREPROCESS = transforms.Compose([
    transforms.Resize((224, 224)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

_model = None


def classify_hazard(image: Image.Image) -> list:
    """Top three classes of the 10-class environment model for one photo."""
    global _model
    if _model is None:
        _model = train_environmental_model.GeoSickEnvNet()
        _model.load_state_dict(torch.load(train_environmental_model.MODEL_WEIGHTS_PATH, map_location="cpu", weights_only=True))
        _model.eval()
    with torch.no_grad():
        probs = torch.softmax(_model(PREPROCESS(image).unsqueeze(0))[0], dim=0)
    top = torch.topk(probs, 3)
    return [
        {"label": train_environmental_model.ENV_CLASSES[i], "score": round(p, 4)}
        for p, i in zip(top.values.tolist(), top.indices.tolist())
    ]


class GeoSickInferenceHandler(BaseHTTPRequestHandler):
    def _send_cors_origin(self):
        origin = self.headers.get('Origin', '')
        if LOCAL_ORIGIN.match(origin):
            self.send_header('Access-Control-Allow-Origin', origin)

    def _send_json(self, data: dict, status: int = 200):
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self._send_cors_origin()
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()
        self.wfile.write(json.dumps(data).encode('utf-8'))

    def do_OPTIONS(self):
        self.send_response(200)
        self._send_cors_origin()
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        
        if parsed.path in ('/', '/health', '/api/v1/health'):
            self._send_json({
                "status": "online",
                "service": "GeoSick local model server",
                "timestamp": time.time()
            })
        elif parsed.path == '/api/v1/models/status':
            stats = flywheel.get_stats()
            self._send_json({"flywheel": stats, "active_model": "GeoSickEnvNet (10 classes)"})
        else:
            self._send_json({"error": "Not Found"}, status=404)

    def do_POST(self):
        parsed = urlparse(self.path)
        origin = self.headers.get('Origin')
        if origin and not LOCAL_ORIGIN.match(origin):
            self._send_json({"error": "Origin not allowed"}, status=403)
            return
        content_length = int(self.headers.get('Content-Length') or 0)
        if content_length > MAX_BODY_BYTES:
            self._send_json({"error": "Body too large"}, status=413)
            return
        try:
            data = json.loads(self.rfile.read(content_length) or b'{}')
        except ValueError:
            data = None
        if not isinstance(data, dict):
            self._send_json({"error": "Send a JSON object"}, status=400)
            return

        if parsed.path == '/api/v1/vision/analyze':
            try:
                raw = base64.b64decode(str(data.get('image', '')).split('base64,')[-1], validate=True)
                image = Image.open(io.BytesIO(raw)).convert('RGB')
            except Exception:
                self._send_json({"error": "Send JSON with a base64 image in 'image'."}, status=400)
                return
            self._send_json({
                "predictions": classify_hazard(image),
                "note": "Experimental model. Do not use it to decide that a place is safe."
            })

        elif parsed.path == '/api/v1/flywheel/feedback':
            result = flywheel.ingest_interaction(
                interaction_type=data.get('interaction_type', 'environmental'),
                input_data=data.get('input_data', ''),
                model_prediction=data.get('model_prediction'),
                user_feedback=data.get('feedback', ''),
                is_verified_correction=data.get('is_verified_correction', True)
            )
            self._send_json(result)

        elif parsed.path == '/api/v1/flywheel/retrain':
            try:
                metrics = train_environmental_model.train_environmental_model(epochs=3)
            except Exception as e:  # for example: no training images on this machine
                self._send_json({"error": f"Training failed: {e}"}, status=500)
                return
            self._send_json({"status": "success", "metrics": metrics})

        else:
            self._send_json({"error": "Endpoint not found"}, status=404)


def run_server():
    server = HTTPServer(('127.0.0.1', PORT), GeoSickInferenceHandler)
    print(f"[*] GeoSick local model server running on http://localhost:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    run_server()

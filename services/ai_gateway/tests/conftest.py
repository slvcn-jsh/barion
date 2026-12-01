"""Keep import-time ASGI configuration synthetic and independent of private env files."""
import os

os.environ.setdefault("BARION_AI_GATEWAY_AUTH_TOKEN", "module-test-token")

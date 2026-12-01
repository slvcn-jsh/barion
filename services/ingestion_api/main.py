"""ASGI entry point; production requires authenticated extraction configuration."""
from .service import create_app

app = create_app()

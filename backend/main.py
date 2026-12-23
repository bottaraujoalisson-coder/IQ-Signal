"""
Mirror entrypoint of root /server.py so running either `python server.py`
or `python -m backend.main` serves the exact same Flask multi-asset backend on port 8000.
"""

from server import app  # noqa: F401

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8000, threaded=True)

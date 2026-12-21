"""The FastAPI reference server for the tests."""
import importlib.util
import sys
from pathlib import Path

import pytest

SERVER = Path(__file__).resolve().parents[2] / "implementations" / "reference-service" / "python" / "server.py"


@pytest.fixture(scope="session")
def reference_server():
    spec = importlib.util.spec_from_file_location("hitl_fastapi_reference", SERVER)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module

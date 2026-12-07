# /// script
# requires-python = ">=3.10"
# dependencies = ["curl_cffi>=0.7"]
# ///
"""One request with a Chrome TLS fingerprint. stdin: {method,url,headers,body}; stdout: {status,body}.

Run via `uv run --script scripts/impersonate.py` (uv caches the env after the first run).
No retries here: the caller owns the budget.
"""
import json
import sys

from curl_cffi import requests

req = json.load(sys.stdin)
try:
    r = requests.request(
        req.get("method", "GET"),
        req["url"],
        headers=req.get("headers") or {},
        data=req.get("body"),
        impersonate="chrome",
        timeout=30,
    )
    json.dump({"status": r.status_code, "body": r.text}, sys.stdout)
except Exception as e:  # network error -> status 0, caller reports failure
    json.dump({"status": 0, "body": str(e)}, sys.stdout)

"""Async DeepSeek client talking to the local ds-free LiteLLM gateway."""

from __future__ import annotations

import asyncio
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

DEFAULT_DS_FREE_DIR = str(Path.home() / "services" / "ds-free")
DEFAULT_BASE_URL = "http://127.0.0.1:4000"
DEFAULT_MODEL = "deepseek-v4.1-flash"
DEEPSEEK_MAX_TOKENS_GATE = 32000  # Required by mt_gateway for DeepSeek models.
MAX_CONCURRENCY = 6


@dataclass(frozen=True)
class CompletionResult:
    """Normalized text and usage result from a single DeepSeek completion."""

    content: str
    model: str
    prompt_tokens: int
    completion_tokens: int


def _ds_free_dir() -> Path:
    return Path(os.environ.get("DS_FREE_DIR", DEFAULT_DS_FREE_DIR).strip() or DEFAULT_DS_FREE_DIR)


def _base_url() -> str:
    raw = os.environ.get("DS_FREE_BASE_URL", DEFAULT_BASE_URL).strip() or DEFAULT_BASE_URL
    return raw.rstrip("/")


def load_api_key() -> str:
    """Load the local gateway API key from env or ds-free's master.key."""
    env_key = os.environ.get("DS_FREE_API_KEY", "").strip()
    if env_key:
        return env_key
    key_path = _ds_free_dir() / "master.key"
    if not key_path.exists():
        raise FileNotFoundError(
            f"DeepSeek API key not found at {key_path} and DS_FREE_API_KEY is unset."
        )
    key = key_path.read_text(encoding="utf-8").strip()
    if not key:
        raise ValueError(f"Empty master.key file: {key_path}")
    return key


class DeepSeekClient:
    """Concurrency-limited async client for local ds-free DeepSeek models."""

    def __init__(
        self,
        *,
        base_url: str | None = None,
        api_key: str | None = None,
        default_model: str | None = None,
        max_concurrency: int = MAX_CONCURRENCY,
        timeout_seconds: float = 180.0,
    ) -> None:
        self.base_url = (base_url or _base_url()).rstrip("/")
        self.api_key = api_key or load_api_key()
        self.default_model = (
            default_model
            or os.environ.get("DS_FREE_CONTEXT_MODEL", DEFAULT_MODEL).strip()
            or DEFAULT_MODEL
        )
        self._semaphore = asyncio.Semaphore(max(1, max_concurrency))
        self._timeout = httpx.Timeout(timeout_seconds, connect=10.0)
        self._http: httpx.AsyncClient | None = None

    async def __aenter__(self) -> DeepSeekClient:
        self._http = httpx.AsyncClient(timeout=self._timeout)
        return self

    async def __aexit__(self, *_: object) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    async def complete(
        self,
        *,
        system: str,
        user: str,
        model: str | None = None,
        reasoning_effort: str = "max",
        temperature: float = 0.0,
        retries: int = 2,
    ) -> CompletionResult:
        """Execute a single chat completion with retry and gateway-required params."""
        chosen_model = (model or self.default_model).strip() or self.default_model
        payload: dict[str, Any] = {
            "model": chosen_model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "max_tokens": DEEPSEEK_MAX_TOKENS_GATE,
            "reasoning_effort": reasoning_effort,
            "temperature": temperature,
        }
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

        async with self._semaphore:
            client = self._http or httpx.AsyncClient(timeout=self._timeout)
            owns_client = self._http is None
            try:
                last_error: Exception | None = None
                for attempt in range(retries + 1):
                    try:
                        resp = await client.post(
                            f"{self.base_url}/v1/chat/completions",
                            headers=headers,
                            json=payload,
                        )
                        if resp.status_code >= 500 and attempt < retries:
                            await asyncio.sleep(0.8 * (attempt + 1))
                            continue
                        resp.raise_for_status()
                        data = resp.json()
                        choice = (data.get("choices") or [{}])[0]
                        message = choice.get("message") or {}
                        content = (message.get("content") or "").strip()
                        usage = data.get("usage") or {}
                        return CompletionResult(
                            content=content,
                            model=data.get("model", chosen_model),
                            prompt_tokens=int(usage.get("prompt_tokens") or 0),
                            completion_tokens=int(usage.get("completion_tokens") or 0),
                        )
                    except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
                        last_error = exc
                        if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code < 500:
                            body = exc.response.text[:500]
                            raise RuntimeError(
                                f"ds-free HTTP {exc.response.status_code}: {body}"
                            ) from exc
                        if attempt < retries:
                            await asyncio.sleep(0.8 * (attempt + 1))
                            continue
                        raise RuntimeError(f"ds-free request failed: {exc}") from exc
                raise RuntimeError(f"ds-free request failed: {last_error}")
            finally:
                if owns_client:
                    await client.aclose()


def extract_json_payload(text: str) -> Any:
    """Parse JSON from model output, tolerating markdown code fences."""
    cleaned = text.strip()
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        for opener, closer in (("{", "}"), ("[", "]")):
            start = cleaned.find(opener)
            end = cleaned.rfind(closer)
            if start != -1 and end > start:
                return json.loads(cleaned[start : end + 1])
        raise

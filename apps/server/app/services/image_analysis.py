import base64
import json
import socket
from time import perf_counter
from urllib import error, request

from app.errors import AppError
from app.schemas.ai_settings import AIProvider
from app.services.ai_settings import resolve_ai_provider_settings
from app.services.diagnostics import record_backend_log, redact_sensitive_text

OPENAI_BASE_URL = "https://api.openai.com"
ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages"
GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
VOLCENGINE_CHAT_COMPLETIONS_URL = "https://ark.cn-beijing.volces.com/api/v3/chat/completions"
ANALYSIS_PROMPT = (
    "Analyze this inspiration image for a local-first design reference library. "
    "Focus on the visual subject, composition, materials, textures, lighting, color palette, mood, styling direction, "
    "and any notable camera or layout cues that would help a designer or image model recreate the look. "
    "Return JSON with keys summary, summary_en, summary_zh, prompt_en, prompt_zh, tags_en, tags_zh, and colors. "
    "summary must match summary_en for backward compatibility. "
    "summary_en must be one concise English sentence that captures the main subject and aesthetic. "
    "summary_zh must be one concise Simplified Chinese sentence with the same meaning as summary_en. "
    "prompt_en must be one detailed English reverse prompt written as a single complete sentence describing subject, style, "
    "composition, lighting, textures/materials, color palette, and mood in image-generation-friendly language without bullet points. "
    "prompt_zh must be one detailed Simplified Chinese reverse prompt with the same level of detail and no bullet points. "
    "tags_en and tags_zh must be arrays of 5 to 10 short style labels covering subject, style, mood, material, palette, and composition. "
    "colors must be 4 to 6 dominant hex colors sampled from the image. "
    "Keep the output factual and grounded in the visible image content only."
)
CHAT_COMPLETION_PROMPT = f"{ANALYSIS_PROMPT} Reply with JSON only and no extra text."
ANALYSIS_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "summary": {"type": "string"},
        "summary_en": {"type": "string"},
        "summary_zh": {"type": "string"},
        "prompt_en": {"type": "string"},
        "prompt_zh": {"type": "string"},
        "tags_en": {"type": "array", "items": {"type": "string"}},
        "tags_zh": {"type": "array", "items": {"type": "string"}},
        "colors": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["summary", "summary_en", "summary_zh", "prompt_en", "prompt_zh", "tags_en", "tags_zh", "colors"],
}
SUPPORTED_IMAGE_MIME_TYPES = {"image/png", "image/jpeg", "image/webp"}


def _error(status_code: int, code: str, message: str) -> AppError:
    return AppError(status_code=status_code, code=code, message=message)


def _normalize_string_list(payload: object) -> list[str]:
    if not isinstance(payload, list):
        return []

    normalized_items: list[str] = []
    for item in payload:
        normalized = str(item).strip()
        if normalized and normalized not in normalized_items:
            normalized_items.append(normalized)

    return normalized_items


def _normalize_hex_colors(payload: object) -> list[str]:
    colors: list[str] = []
    for item in _normalize_string_list(payload):
        candidate = item.upper()
        if not candidate.startswith("#"):
            candidate = f"#{candidate}"
        if len(candidate) == 7 and all(character in "#0123456789ABCDEF" for character in candidate):
            colors.append(candidate)
    return colors[:6]


def detect_supported_image_mime_type(payload: bytes) -> str | None:
    if payload.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"

    if payload.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"

    if payload.startswith(b"RIFF") and payload[8:12] == b"WEBP":
        return "image/webp"

    return None


def _normalize_result(payload: object) -> dict[str, object]:
    if not isinstance(payload, dict):
        raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned an invalid analysis payload")

    summary = str(payload.get("summary", "")).strip()
    summary_en = str(payload.get("summary_en", "")).strip() or summary
    summary_zh = str(payload.get("summary_zh", "")).strip() or summary
    if not summary:
        summary = summary_en or summary_zh
    prompt_en = str(payload.get("prompt_en", "")).strip()
    prompt_zh = str(payload.get("prompt_zh", "")).strip()
    tags_en = _normalize_string_list(payload.get("tags_en", []))
    tags_zh = _normalize_string_list(payload.get("tags_zh", []))
    colors = _normalize_hex_colors(payload.get("colors", []))

    if not summary or not summary_en or not summary_zh or not prompt_en or not prompt_zh:
        raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned an incomplete analysis payload")
    if not tags_en or not tags_zh or not colors:
        raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned an incomplete analysis payload")

    return {
        "summary": summary,
        "summary_en": summary_en,
        "summary_zh": summary_zh,
        "prompt_en": prompt_en,
        "prompt_zh": prompt_zh,
        "tags_en": tags_en[:12],
        "tags_zh": tags_zh[:12],
        "colors": colors,
    }


def _provider_transport_message(exc: BaseException) -> str:
    if isinstance(exc, TimeoutError):
        return "AI provider request timed out"

    reason = getattr(exc, "reason", None)
    if isinstance(reason, TimeoutError):
        return "AI provider request timed out"
    if reason:
        return f"AI provider request failed: {reason}"

    return "AI provider request failed"


def _extract_output_text(response_payload: object) -> str:
    if not isinstance(response_payload, dict):
        return ""

    direct_output_text = response_payload.get("output_text")
    candidates: list[str] = []

    if isinstance(direct_output_text, str) and direct_output_text.strip():
        candidates.append(direct_output_text.strip())

    output_items = response_payload.get("output")
    if isinstance(output_items, list):
        for output_item in output_items:
            if not isinstance(output_item, dict):
                continue

            content_items = output_item.get("content")
            if not isinstance(content_items, list):
                continue

            for content_item in content_items:
                if not isinstance(content_item, dict):
                    continue

                content_type = str(content_item.get("type", "")).strip().lower()
                if content_type not in {"output_text", "text", ""}:
                    continue

                text_value = content_item.get("text")
                if isinstance(text_value, str) and text_value.strip():
                    candidates.append(text_value.strip())
                    continue

                if isinstance(text_value, dict):
                    nested_text = text_value.get("value") or text_value.get("text")
                    if isinstance(nested_text, str) and nested_text.strip():
                        candidates.append(nested_text.strip())

    json_candidates: list[tuple[str, str]] = []
    for candidate in candidates:
        try:
            parsed_candidate = json.loads(candidate)
        except json.JSONDecodeError:
            continue

        if isinstance(parsed_candidate, dict):
            canonical_candidate = json.dumps(parsed_candidate, sort_keys=True, separators=(",", ":"))
            json_candidates.append((candidate, canonical_candidate))

    unique_json_candidates: list[str] = []
    seen_canonical_candidates: set[str] = set()
    for original_candidate, canonical_candidate in json_candidates:
        if canonical_candidate in seen_canonical_candidates:
            continue
        seen_canonical_candidates.add(canonical_candidate)
        unique_json_candidates.append(original_candidate)

    if len(unique_json_candidates) == 1:
        return unique_json_candidates[0]
    if len(unique_json_candidates) > 1:
        raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned ambiguous analysis output")

    return candidates[0] if len(candidates) == 1 else ""


def _responses_url(base_url: str) -> str:
    normalized_base_url = base_url.rstrip("/")
    if normalized_base_url.endswith("/v1"):
        return f"{normalized_base_url}/responses"
    return f"{normalized_base_url}/v1/responses"


def _google_generate_content_url(model_id: str) -> str:
    normalized_model_id = model_id if model_id.startswith("models/") else f"models/{model_id}"
    return f"{GOOGLE_BASE_URL}/{normalized_model_id}:generateContent"


def _extract_chat_completion_text(response_payload: object) -> str:
    if not isinstance(response_payload, dict):
        return ""

    choices = response_payload.get("choices")
    if not isinstance(choices, list):
        return ""

    for choice in choices:
        if not isinstance(choice, dict):
            continue

        message = choice.get("message")
        if not isinstance(message, dict):
            continue

        content = message.get("content")
        if isinstance(content, str) and content.strip():
            return content.strip()

        if not isinstance(content, list):
            continue

        parts: list[str] = []
        for part in content:
            if not isinstance(part, dict):
                continue
            text_value = part.get("text")
            if isinstance(text_value, str) and text_value.strip():
                parts.append(text_value.strip())

        if parts:
            return "\n".join(parts)

    return ""


def _extract_google_output_text(response_payload: object) -> str:
    if not isinstance(response_payload, dict):
        return ""

    candidates = response_payload.get("candidates")
    if not isinstance(candidates, list):
        return ""

    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue

        content = candidate.get("content")
        if not isinstance(content, dict):
            continue

        parts = content.get("parts")
        if not isinstance(parts, list):
            continue

        text_parts: list[str] = []
        for part in parts:
            if not isinstance(part, dict):
                continue
            text_value = part.get("text")
            if isinstance(text_value, str) and text_value.strip():
                text_parts.append(text_value.strip())

        if text_parts:
            return "\n".join(text_parts)

    return ""


def _extract_anthropic_tool_input(response_payload: object) -> object:
    if not isinstance(response_payload, dict):
        return None

    content_items = response_payload.get("content")
    if not isinstance(content_items, list):
        return None

    for content_item in content_items:
        if not isinstance(content_item, dict):
            continue

        if str(content_item.get("type", "")).strip().lower() != "tool_use":
            continue

        return content_item.get("input")

    return None


def _extract_error_message(payload: object) -> str | None:
    if isinstance(payload, dict):
        error_value = payload.get("error")
        if isinstance(error_value, dict):
            for key in ("message", "detail", "msg"):
                value = error_value.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()
        if isinstance(error_value, str) and error_value.strip():
            return error_value.strip()

        for key in ("message", "detail", "msg"):
            value = payload.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()

    if isinstance(payload, list):
        for item in payload:
            message = _extract_error_message(item)
            if message:
                return message

    return None


def _post_json(*, url: str, request_body: dict[str, object], headers: dict[str, str]) -> object:
    http_request = request.Request(
        url=url,
        data=json.dumps(request_body).encode("utf-8"),
        headers=headers,
        method="POST",
    )

    try:
        with request.urlopen(http_request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))
    except error.HTTPError as exc:
        try:
            error_payload = json.loads(exc.read().decode("utf-8"))
            message = _extract_error_message(error_payload) or "AI provider request failed"
        except Exception:
            message = "AI provider request failed"
        raise _error(502, "AI_ANALYSIS_FAILED", message) from exc
    except (error.URLError, TimeoutError, socket.timeout) as exc:
        raise _error(502, "AI_ANALYSIS_FAILED", _provider_transport_message(exc)) from exc


def _analyze_with_openai(*, payload: bytes, mime_type: str, api_key: str, model_id: str, base_url: str) -> dict[str, object]:
    encoded = base64.b64encode(payload).decode("utf-8")
    response_payload = _post_json(
        url=_responses_url(base_url),
        request_body={
            "model": model_id,
            "input": [
                {
                    "role": "user",
                    "content": [
                        {"type": "input_text", "text": ANALYSIS_PROMPT},
                        {"type": "input_image", "image_url": f"data:{mime_type};base64,{encoded}"},
                    ],
                }
            ],
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "inspiration_analysis",
                    "schema": ANALYSIS_SCHEMA,
                }
            },
        },
        headers={
            "authorization": f"Bearer {api_key}",
            "content-type": "application/json",
        },
    )

    output_text = _extract_output_text(response_payload)
    if output_text:
        try:
            return _normalize_result(json.loads(output_text))
        except json.JSONDecodeError as exc:
            raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned invalid JSON output") from exc

    raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned no analysis output")


def _analyze_with_anthropic(*, payload: bytes, mime_type: str, api_key: str, model_id: str) -> dict[str, object]:
    encoded = base64.b64encode(payload).decode("utf-8")
    response_payload = _post_json(
        url=ANTHROPIC_MESSAGES_URL,
        request_body={
            "model": model_id,
            "max_tokens": 512,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": mime_type,
                                "data": encoded,
                            },
                        },
                        {"type": "text", "text": ANALYSIS_PROMPT},
                    ],
                }
            ],
            "tools": [
                {
                    "name": "inspiration_analysis",
                    "description": "Return the image analysis as structured JSON.",
                    "input_schema": ANALYSIS_SCHEMA,
                }
            ],
            "tool_choice": {"type": "tool", "name": "inspiration_analysis"},
        },
        headers={
            "content-type": "application/json",
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        },
    )

    tool_input = _extract_anthropic_tool_input(response_payload)
    if tool_input is not None:
        return _normalize_result(tool_input)

    raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned no analysis output")


def _analyze_with_google(*, payload: bytes, mime_type: str, api_key: str, model_id: str) -> dict[str, object]:
    encoded = base64.b64encode(payload).decode("utf-8")
    response_payload = _post_json(
        url=_google_generate_content_url(model_id),
        request_body={
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"inlineData": {"mimeType": mime_type, "data": encoded}},
                        {"text": ANALYSIS_PROMPT},
                    ],
                }
            ],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseJsonSchema": ANALYSIS_SCHEMA,
            },
        },
        headers={
            "content-type": "application/json",
            "x-goog-api-key": api_key,
        },
    )

    output_text = _extract_google_output_text(response_payload)
    if output_text:
        try:
            return _normalize_result(json.loads(output_text))
        except json.JSONDecodeError as exc:
            raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned invalid JSON output") from exc

    raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned no analysis output")


def _analyze_with_volcengine(*, payload: bytes, mime_type: str, api_key: str, model_id: str) -> dict[str, object]:
    encoded = base64.b64encode(payload).decode("utf-8")
    response_payload = _post_json(
        url=VOLCENGINE_CHAT_COMPLETIONS_URL,
        request_body={
            "model": model_id,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": CHAT_COMPLETION_PROMPT},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:{mime_type};base64,{encoded}"},
                        },
                    ],
                }
            ],
            "response_format": {"type": "json_object"},
        },
        headers={
            "authorization": f"Bearer {api_key}",
            "content-type": "application/json",
        },
    )

    output_text = _extract_chat_completion_text(response_payload)
    if output_text:
        try:
            return _normalize_result(json.loads(output_text))
        except json.JSONDecodeError as exc:
            raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned invalid JSON output") from exc

    raise _error(502, "AI_ANALYSIS_FAILED", "AI provider returned no analysis output")


def analyze_image(*, payload: bytes, mime_type: str) -> dict[str, object]:
    started = perf_counter()
    resolved = resolve_ai_provider_settings()
    if resolved is None or not resolved.api_key or not resolved.model_id:
        record_backend_log(
            "warn",
            "ai_analysis",
            "AI analysis skipped because provider settings are incomplete",
            context={"mime_type": mime_type, "payload_bytes": len(payload)},
            duration_ms=(perf_counter() - started) * 1000.0,
            force_backend_file=True,
        )
        raise _error(503, "AI_PROVIDER_NOT_CONFIGURED", "AI analysis provider is not configured")

    try:
        if resolved.provider == "openai":
            result = _analyze_with_openai(
                payload=payload,
                mime_type=mime_type,
                api_key=resolved.api_key,
                model_id=resolved.model_id,
                base_url=resolved.legacy_openai_base_url or OPENAI_BASE_URL,
            )
        elif resolved.provider == "anthropic":
            result = _analyze_with_anthropic(
                payload=payload,
                mime_type=mime_type,
                api_key=resolved.api_key,
                model_id=resolved.model_id,
            )
        elif resolved.provider == "google":
            result = _analyze_with_google(
                payload=payload,
                mime_type=mime_type,
                api_key=resolved.api_key,
                model_id=resolved.model_id,
            )
        elif resolved.provider == "volcengine":
            result = _analyze_with_volcengine(
                payload=payload,
                mime_type=mime_type,
                api_key=resolved.api_key,
                model_id=resolved.model_id,
            )
        else:
            raise _error(503, "AI_PROVIDER_NOT_CONFIGURED", "AI analysis provider is not configured")
    except AppError as exc:
        masked_error = redact_sensitive_text(exc.message)
        record_backend_log(
            "error",
            "ai_analysis",
            f"AI analysis failed ({resolved.provider}): {masked_error}",
            context={
                "provider": resolved.provider,
                "model_id": resolved.model_id,
                "mime_type": mime_type,
                "payload_bytes": len(payload),
                "error_code": exc.code,
                "status_code": exc.status_code,
                "error": masked_error,
            },
            duration_ms=(perf_counter() - started) * 1000.0,
            force_backend_file=True,
        )
        raise

    record_backend_log(
        "info",
        "ai_analysis",
        f"AI analysis completed via {resolved.provider}",
        context={
            "provider": resolved.provider,
            "model_id": resolved.model_id,
            "mime_type": mime_type,
            "payload_bytes": len(payload),
            "tag_count": len(result.get("tags_en", [])) if isinstance(result.get("tags_en"), list) else 0,
        },
        duration_ms=(perf_counter() - started) * 1000.0,
        force_backend_file=True,
    )
    return result


def test_provider_connection(
    *,
    provider: AIProvider,
    model_id: str | None,
    api_key: str,
    legacy_openai_base_url: str | None = None,
) -> str:
    started = perf_counter()
    resolved_model_id = (model_id or "").strip()
    if not resolved_model_id:
        raise _error(422, "MODEL_ID_REQUIRED", "Model / endpoint ID is required")

    try:
        if provider == "openai":
            _post_json(
                url=_responses_url(legacy_openai_base_url or OPENAI_BASE_URL),
                request_body={"model": resolved_model_id, "input": "Reply with OK", "max_output_tokens": 4},
                headers={"authorization": f"Bearer {api_key}", "content-type": "application/json"},
            )
            message = "OpenAI connection successful"
        elif provider == "anthropic":
            _post_json(
                url=ANTHROPIC_MESSAGES_URL,
                request_body={
                    "model": resolved_model_id,
                    "max_tokens": 8,
                    "messages": [{"role": "user", "content": [{"type": "text", "text": "Reply with OK"}]}],
                },
                headers={
                    "content-type": "application/json",
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                },
            )
            message = "Anthropic connection successful"
        elif provider == "google":
            _post_json(
                url=_google_generate_content_url(resolved_model_id),
                request_body={"contents": [{"parts": [{"text": "Reply with OK"}]}]},
                headers={"content-type": "application/json", "x-goog-api-key": api_key},
            )
            message = "Google AI Studio connection successful"
        elif provider == "volcengine":
            _post_json(
                url=VOLCENGINE_CHAT_COMPLETIONS_URL,
                request_body={
                    "model": resolved_model_id,
                    "messages": [{"role": "user", "content": [{"type": "text", "text": "Reply with OK"}]}],
                    "max_tokens": 8,
                },
                headers={"authorization": f"Bearer {api_key}", "content-type": "application/json"},
            )
            message = "ByteDance Volcano / Ark connection successful"
        else:
            raise _error(503, "AI_PROVIDER_NOT_CONFIGURED", "AI analysis provider is not configured")
    except AppError as exc:
        masked_error = redact_sensitive_text(exc.message)
        record_backend_log(
            "warn",
            "ai_connection_test",
            f"AI connection test failed ({provider}): {masked_error}",
            context={
                "provider": provider,
                "model_id": resolved_model_id,
                "error_code": exc.code,
                "error": masked_error,
            },
            duration_ms=(perf_counter() - started) * 1000.0,
            force_backend_file=True,
        )
        raise

    record_backend_log(
        "info",
        "ai_connection_test",
        f"AI connection test succeeded ({provider})",
        context={"provider": provider, "model_id": resolved_model_id},
        duration_ms=(perf_counter() - started) * 1000.0,
        force_backend_file=True,
    )
    return message

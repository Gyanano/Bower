from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


class AppError(Exception):
    def __init__(self, status_code: int, code: str, message: str):
        self.status_code = status_code
        self.code = code
        self.message = message
        super().__init__(message)


def error_response(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"error": {"code": code, "message": message}},
    )


async def app_error_handler(request: Request, exc: AppError) -> JSONResponse:
    try:
        from app.services.diagnostics import record_backend_log

        request_id = getattr(request.state, "request_id", None)
        request.state.error_logged = True
        level = "error" if exc.status_code >= 500 else "warn"
        record_backend_log(
            level,
            "http_error",
            f"{exc.code}: {exc.message}",
            context={
                "code": exc.code,
                "status_code": exc.status_code,
                "method": request.method,
                "path": request.url.path,
            },
            request_id=request_id,
            force_backend_file=True,
        )
    except Exception:
        pass
    return error_response(exc.status_code, exc.code, exc.message)


async def request_validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    first_error = exc.errors()[0] if exc.errors() else None
    message = first_error.get("msg", "Request validation failed") if first_error else "Request validation failed"
    try:
        from app.services.diagnostics import record_backend_log

        request_id = getattr(request.state, "request_id", None)
        request.state.error_logged = True
        record_backend_log(
            "warn",
            "validation_error",
            f"INVALID_REQUEST: {message}",
            context={
                "code": "INVALID_REQUEST",
                "status_code": 422,
                "method": request.method,
                "path": request.url.path,
            },
            request_id=request_id,
            force_backend_file=True,
        )
    except Exception:
        pass
    return error_response(422, "INVALID_REQUEST", message)

"""Error hierarchy for the Amazon haul prototype."""


class HaulError(Exception):
    code = "HAUL_ERROR"

    def __init__(self, message, details=None):
        super().__init__(message)
        self.message = message
        self.details = details or {}


class ConfigError(HaulError):
    code = "CONFIG_ERROR"


class PayloadError(HaulError):
    code = "INVALID_PAYLOAD"


class NoticeOnlyError(HaulError):
    code = "NOTICE_ONLY"


class AuthError(HaulError):
    code = "AUTH_NOT_CONFIGURED"


class TransientError(HaulError):
    code = "TRANSIENT_ERROR"


class RateLimitError(TransientError):
    code = "RATE_LIMITED"


class CaptchaRequiredError(HaulError):
    code = "CAPTCHA_REQUIRED"


class McpProtocolError(HaulError):
    code = "MCP_PROTOCOL_ERROR"


class VendorError(HaulError):
    code = "VENDOR_ERROR"

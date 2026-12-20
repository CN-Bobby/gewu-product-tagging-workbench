"""Minimal MCP HTTP JSON-RPC 2.0 client (stdlib only, no credential logging)."""

import json
import socket
import urllib.error
import urllib.request

from .errors import AuthError, CaptchaRequiredError, McpProtocolError, TransientError, VendorError
from .io_util import canonical_json, sha256_text

CAPTCHA_MARKERS = (
    "captcha",
    "验证码",
    "人机验证",
    "robot check",
    "are you a robot",
    "verify you are human",
    "security check",
)


class UrllibTransport:
    def post(self, url, headers, body, timeout):
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                status = getattr(response, "status", 200)
                resp_headers = {k.lower(): v for k, v in response.headers.items()}
                return status, resp_headers, response.read()
        except urllib.error.HTTPError as exc:
            resp_headers = {k.lower(): v for k, v in (exc.headers.items() if exc.headers else [])}
            try:
                payload = exc.read()
            except Exception:
                payload = b""
            return exc.code, resp_headers, payload


def detect_captcha(text):
    if not text:
        return False
    low = text.lower()
    return any(marker in low for marker in CAPTCHA_MARKERS)


def parse_sse_messages(text):
    messages = []
    data_lines = []
    for line in text.splitlines():
        if line.startswith("data:"):
            data_lines.append(line[5:].strip())
        elif line.strip() == "" and data_lines:
            joined = "\n".join(data_lines)
            data_lines = []
            try:
                messages.append(json.loads(joined))
            except Exception:
                continue
    if data_lines:
        try:
            messages.append(json.loads("\n".join(data_lines)))
        except Exception:
            pass
    return messages


class McpClient:
    """MCP client; auth headers are held only in memory and never logged."""

    def __init__(
        self,
        source,
        url,
        headers=None,
        timeout=30,
        max_retries=2,
        backoff_base=0.5,
        protocol_version="2024-11-05",
        transport=None,
        sleep_fn=None,
        auth_source="env",
    ):
        self.source = source
        self._url = url
        self._base_headers = dict(headers or {})
        self.timeout = timeout
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.protocol_version = protocol_version
        self.transport = transport or UrllibTransport()
        import time as _time

        self.sleep_fn = sleep_fn or _time.sleep
        self.auth_source = auth_source
        self.session_id = None
        self.server_info = {}
        self.negotiated_protocol = None
        self.tool_names = []
        self.tools_hash = None
        self.request_count = 0
        self.retry_count = 0
        self._next_id = 1

    def _headers(self, extra=None):
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        headers.update(self._base_headers)
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        if extra:
            headers.update(extra)
        return headers

    def _rpc(self, method, params=None, notify=False):
        payload = {"jsonrpc": "2.0", "method": method}
        request_id = None
        if not notify:
            request_id = self._next_id
            self._next_id += 1
            payload["id"] = request_id
        if params is not None:
            payload["params"] = params
        body = canonical_json(payload).encode("utf-8")

        last_error = None
        retry_after = None
        for attempt in range(self.max_retries + 1):
            self.request_count += 1
            retry_after = None
            try:
                status, resp_headers, resp_body = self.transport.post(
                    self._url, self._headers(), body, self.timeout
                )
            except (socket.timeout, TimeoutError):
                last_error = ("TIMEOUT", "MCP 请求超时（%ss）" % self.timeout)
            except urllib.error.URLError as exc:
                if isinstance(exc.reason, (socket.timeout, TimeoutError)):
                    last_error = ("TIMEOUT", "MCP 请求超时（%ss）" % self.timeout)
                else:
                    last_error = ("NETWORK_ERROR", "MCP 网络连接失败")
            except OSError:
                last_error = ("NETWORK_ERROR", "MCP 网络连接失败")
            else:
                if status in (429, 500, 502, 503, 504):
                    last_error = ("HTTP_%d" % status, "MCP 暂时不可用 HTTP %d" % status)
                    if status == 429:
                        try:
                            header_value = resp_headers.get("retry-after")
                            if header_value is not None:
                                retry_after = max(0.0, min(60.0, float(str(header_value).strip())))
                        except (TypeError, ValueError):
                            retry_after = None
                elif status in (401, 403):
                    raise AuthError("MCP 授权失败 HTTP %d（请检查现有配置或环境变量，不回显凭据）" % status)
                elif status >= 400:
                    raise McpProtocolError("MCP HTTP %d" % status)
                else:
                    text = resp_body.decode("utf-8", errors="replace") if resp_body else ""
                    content_type = (resp_headers.get("content-type") or "").lower()
                    if (
                        "text/event-stream" in content_type
                        or text.lstrip().startswith("event:")
                        or text.lstrip().startswith("data:")
                    ):
                        messages = parse_sse_messages(text)
                    else:
                        try:
                            parsed = json.loads(text) if text.strip() else {}
                        except Exception:
                            raise McpProtocolError("MCP 响应不是合法 JSON")
                        messages = [parsed]
                    if notify:
                        return None, resp_headers
                    message = None
                    for candidate in messages:
                        if isinstance(candidate, dict) and candidate.get("id") == request_id:
                            message = candidate
                            break
                    if message is None and messages:
                        message = messages[-1]
                    if not isinstance(message, dict):
                        raise McpProtocolError("MCP 响应缺少 JSON-RPC 消息")
                    if message.get("error"):
                        err = message["error"]
                        code = err.get("code") if isinstance(err, dict) else None
                        msg = str(err.get("message") if isinstance(err, dict) else err)[:160]
                        raise McpProtocolError("MCP 错误 code=%s message=%s" % (code, msg))
                    result = message.get("result", {})
                    text_dump = _result_text(result)
                    if detect_captcha(text_dump):
                        raise CaptchaRequiredError("服务返回人机验证/验证码，已停止该来源且未绕过")
                    return result, resp_headers

            if attempt < self.max_retries:
                self.retry_count += 1
                delay = min(8.0, self.backoff_base * (2 ** attempt))
                if retry_after is not None:
                    delay = max(delay, retry_after)
                self.sleep_fn(delay)
        raise TransientError("%s（已重试 %d 次）" % (last_error[1], self.max_retries))

    def handshake(self):
        result, headers = self._rpc(
            "initialize",
            {
                "protocolVersion": self.protocol_version,
                "capabilities": {},
                "clientInfo": {"name": "amazon-haul-prototype", "version": "0.1.0"},
            },
        )
        session = None
        for key, value in headers.items():
            if key.lower() == "mcp-session-id":
                session = value
                break
        self.session_id = session
        if isinstance(result, dict):
            self.negotiated_protocol = result.get("protocolVersion")
            self.server_info = result.get("serverInfo") or {}
        try:
            self._rpc("notifications/initialized", None, notify=True)
        except McpProtocolError:
            pass
        tools_result, _ = self._rpc("tools/list", {})
        tools = tools_result.get("tools") if isinstance(tools_result, dict) else []
        tools = tools or []
        self.tool_names = sorted(t.get("name") for t in tools if isinstance(t, dict) and t.get("name"))
        schema_blob = canonical_json(
            [{"name": t.get("name"), "inputSchema": t.get("inputSchema")} for t in tools if isinstance(t, dict)]
        )
        self.tools_hash = sha256_text(schema_blob)[:16]
        return {
            "server_name": self.server_info.get("name"),
            "server_version": self.server_info.get("version"),
            "protocol": self.negotiated_protocol,
            "tools_count": len(self.tool_names),
            "tools_hash": self.tools_hash,
            "auth_source": self.auth_source,
        }

    def ensure_tools(self, required):
        missing = [name for name in required if name not in self.tool_names]
        if missing:
            raise McpProtocolError("MCP 服务未暴露所需工具: %s" % ", ".join(missing))

    def call_tool(self, name, arguments):
        result, _ = self._rpc("tools/call", {"name": name, "arguments": arguments})
        if not isinstance(result, dict):
            raise McpProtocolError("tools/call 返回体不是对象")
        text_dump = _result_text(result)
        if detect_captcha(text_dump):
            raise CaptchaRequiredError("服务返回人机验证/验证码，已停止该来源且未绕过")
        if result.get("isError"):
            preview = text_dump[:160]
            raise VendorError("工具 %s 返回 isError: %s" % (name, preview))
        return result


def _result_text(result):
    if not isinstance(result, dict):
        return str(result)
    content = result.get("content")
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                parts.append(block["text"])
            elif isinstance(block, str):
                parts.append(block)
        return "\n".join(parts)
    try:
        return json.dumps(result, ensure_ascii=False)[:20000]
    except Exception:
        return ""

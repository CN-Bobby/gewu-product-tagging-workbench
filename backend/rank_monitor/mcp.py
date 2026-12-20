"""Minimal MCP JSON-RPC client (stdlib only). Credentials stay in memory."""
import json
import socket
import time
import urllib.error
import urllib.request

CAPTCHA_MARKERS = (
    "captcha", "验证码", "人机验证", "robot check", "are you a robot",
    "verify you are human", "security check",
)


class McpError(RuntimeError):
    pass


class AuthError(McpError):
    pass


class ProtocolError(McpError):
    pass


class CaptchaError(McpError):
    pass


def canonical_json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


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
    except Exception:  # noqa: BLE001
        return ""


def parse_sse(text):
    messages = []
    data = []
    for line in text.splitlines():
        if line.startswith("data:"):
            data.append(line[5:].strip())
        elif not line.strip() and data:
            try:
                messages.append(json.loads("\n".join(data)))
            except ValueError:
                pass
            data = []
    if data:
        try:
            messages.append(json.loads("\n".join(data)))
        except ValueError:
            pass
    return messages


class McpClient:
    def __init__(self, url, headers=None, timeout=45, max_retries=2, protocol="2025-06-18"):
        self.url = url
        self.headers = dict(headers or {})
        self.timeout = timeout
        self.max_retries = max_retries
        self.protocol = protocol
        self.protocol_version = None
        self.session_id = None
        self.tool_names = []
        self.server_info = {}
        self._next_id = 1
        self._ready = False

    def _request_headers(self):
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        headers.update(self.headers)
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        if self.protocol_version:
            headers["MCP-Protocol-Version"] = self.protocol_version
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

        last = None
        for attempt in range(self.max_retries + 1):
            request = urllib.request.Request(self.url, data=body, headers=self._request_headers(), method="POST")
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    status = getattr(response, "status", 200)
                    raw_headers = {k.lower(): v for k, v in response.headers.items()}
                    raw = response.read()
            except urllib.error.HTTPError as exc:
                status = exc.code
                raw_headers = {k.lower(): v for k, v in (exc.headers.items() if exc.headers else [])}
                try:
                    raw = exc.read()
                except Exception:  # noqa: BLE001
                    raw = b""
            except (socket.timeout, TimeoutError):
                last = "MCP 请求超时"
                raw = None
                status = None
            except (urllib.error.URLError, OSError):
                last = "MCP 网络连接失败"
                raw = None
                status = None

            if raw is not None:
                if status in (401, 403):
                    raise AuthError(f"MCP 授权失败 HTTP {status}（请检查 SellerSprite 密钥）")
                if status == 429 or (status and status >= 500):
                    last = f"MCP 暂时不可用 HTTP {status}"
                elif status and status >= 400:
                    raise ProtocolError(f"MCP HTTP {status}")
                else:
                    text = raw.decode("utf-8", errors="replace")
                    content_type = (raw_headers.get("content-type") or "").lower()
                    if "text/event-stream" in content_type or text.lstrip().startswith(("event:", "data:")):
                        messages = parse_sse(text)
                    else:
                        try:
                            messages = [json.loads(text)] if text.strip() else []
                        except ValueError:
                            raise ProtocolError("MCP 响应不是合法 JSON") from None
                    if notify:
                        return None, raw_headers
                    message = next((m for m in messages if isinstance(m, dict) and m.get("id") == request_id),
                                   messages[-1] if messages else None)
                    if not isinstance(message, dict):
                        raise ProtocolError("MCP 响应缺少 JSON-RPC 消息")
                    if message.get("error"):
                        err = message["error"]
                        detail = err.get("message") if isinstance(err, dict) else err
                        raise ProtocolError(f"MCP 错误：{str(detail)[:200]}")
                    result = message.get("result", {})
                    if any(marker in _result_text(result).lower() for marker in CAPTCHA_MARKERS):
                        raise CaptchaError("服务返回人机验证/验证码，已停止且未绕过")
                    return result, raw_headers

            if attempt < self.max_retries:
                time.sleep(min(8.0, 0.5 * (2 ** attempt)))
        raise McpError(last or "MCP 调用失败")

    def handshake(self):
        result, headers = self._rpc("initialize", {
            "protocolVersion": self.protocol,
            "capabilities": {},
            "clientInfo": {"name": "rank-monitor", "version": "0.1.0"},
        })
        self.session_id = next((v for k, v in headers.items() if k.lower() == "mcp-session-id"), None)
        if isinstance(result, dict):
            self.server_info = result.get("serverInfo") or {}
            self.protocol = result.get("protocolVersion") or self.protocol
        self.protocol_version = self.protocol
        try:
            self._rpc("notifications/initialized", None, notify=True)
        except ProtocolError:
            pass
        tools, _ = self._rpc("tools/list", {})
        entries = tools.get("tools") if isinstance(tools, dict) else []
        self.tool_names = sorted(t.get("name") for t in entries or [] if isinstance(t, dict) and t.get("name"))
        self._ready = True
        return {"server": self.server_info.get("name"), "tools": len(self.tool_names)}

    def call(self, name, arguments):
        if not getattr(self, "_ready", False):
            self.handshake()
        if self.tool_names and name not in self.tool_names:
            raise ProtocolError(f"MCP 服务未暴露工具 {name}")
        result, _ = self._rpc("tools/call", {"name": name, "arguments": arguments})
        if not isinstance(result, dict):
            raise ProtocolError("tools/call 返回体不是对象")
        if result.get("isError"):
            raise ProtocolError(f"工具 {name} 返回错误：{_result_text(result)[:200]}")
        return result


def structured(payload):
    """Unwrap SellerSprite's structuredContent / content[].text envelope."""
    if not isinstance(payload, dict):
        return {}
    if isinstance(payload.get("structuredContent"), dict):
        return payload["structuredContent"]
    if "items" in payload or "billing" in payload:
        return payload
    for part in payload.get("content", []) or []:
        if isinstance(part, dict) and part.get("type") == "text":
            try:
                value = json.loads(part["text"])
            except (KeyError, ValueError, TypeError):
                continue
            if isinstance(value, dict) and ("items" in value or "billing" in value):
                return value
    return {}

# -*- coding: utf-8 -*-
"""词卡本地服务：静态资源 + 本地 Ollama 代理 + 我的词卡存储。

启动: python server.py [端口]
访问: http://127.0.0.1:8765
"""
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

APP_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(APP_DIR, "data")
CUSTOM_FILE = os.path.join(DATA_DIR, "custom.json")
RUNTIME_FILE = os.path.join(APP_DIR, "runtime.json")
OLLAMA = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
KOKORO = os.environ.get("KOKORO_HOST", "http://127.0.0.1:8880").rstrip("/")
DEFAULT_PORT = 8765

# 英音音色（Kokoro）
UK_VOICES = [
    {"id": "bf_emma", "name": "Emma（英音女声）"},
    {"id": "bf_isabella", "name": "Isabella（英音女声）"},
    {"id": "bf_alice", "name": "Alice（英音女声）"},
    {"id": "bf_lily", "name": "Lily（英音女声）"},
    {"id": "bm_george", "name": "George（英音男声）"},
    {"id": "bm_fable", "name": "Fable（英音男声）"},
    {"id": "bm_daniel", "name": "Daniel（英音男声）"},
    {"id": "bm_lewis", "name": "Lewis（英音男声）"},
]

_lock = threading.Lock()


def load_custom():
    if not os.path.exists(CUSTOM_FILE):
        return []
    try:
        with open(CUSTOM_FILE, encoding="utf-8") as f:
            d = json.load(f)
        return d.get("cards", [])
    except Exception:
        return []


def save_custom(cards):
    with _lock:
        tmp = CUSTOM_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"cards": cards, "updated": int(time.time())}, f, ensure_ascii=False, indent=1)
        os.replace(tmp, CUSTOM_FILE)


def ollama_get(path, timeout=4):
    with urllib.request.urlopen(OLLAMA + path, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


PROMPT = """你是一位雅思词汇老师。请讲解英文单词 “{w}”{ctx}，供中文母语的雅思考生使用。
严格按下面的格式输出，使用中文说明，不要输出格式之外的任何内容（不要开场白、不要结尾、不要 Markdown 标题符号）：

【音标】/英式音标/
【词性】词性缩写，例如 n. / v. / adj.
【释义】1. 词性 中文释义；2. 词性 中文释义（最多 2 条，不同义项用分号隔开）
【短语】
- 英文短语 —— 中文意思
- 英文短语 —— 中文意思
- 英文短语 —— 中文意思
【例句】- 英文例句（不超过 18 个单词） —— 中文翻译
【提示】一句话说明搭配要点或易混词
"""


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "WordCard/1.0"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=APP_DIR, **kw)

    # ---------- helpers ----------
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return {}

    def end_headers(self):
        if self.path.startswith("/api/"):
            self.send_header("Access-Control-Allow-Origin", "*")
        elif re.search(r"\.(html|js|css|json)$", self.path.split("?")[0]):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        if sys.stderr is None:  # pythonw 后台启动时没有控制台
            return
        if "/api/" in (self.path or ""):
            try:
                sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))
            except Exception:
                pass

    # ---------- routes ----------
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET,POST,PUT,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/health":
            info = {"ok": True, "ollama": False, "models": [], "tts": False, "voices": UK_VOICES,
                    "endpoint": OLLAMA, "kokoro": KOKORO}
            try:
                tags = ollama_get("/api/tags", 2.5)
                info["ollama"] = True
                info["models"] = [{"name": m.get("name"), "size": m.get("size")} for m in tags.get("models", [])]
            except Exception as e:
                info["error"] = str(e)
            try:
                with urllib.request.urlopen(KOKORO + "/health", timeout=3.0) as r:
                    info["tts"] = r.status == 200
            except Exception:
                info["tts"] = False
            return self._json(info)
        if path == "/api/custom":
            return self._json({"cards": load_custom()})
        return super().do_GET()

    def do_PUT(self):
        if self.path.split("?")[0] == "/api/custom":
            data = self._body()
            cards = data.get("cards")
            if not isinstance(cards, list):
                return self._json({"ok": False, "error": "cards must be a list"}, 400)
            save_custom(cards)
            return self._json({"ok": True, "count": len(cards)})
        self._json({"error": "not found"}, 404)

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/lookup":
            return self._lookup()
        if path == "/api/tts":
            return self._tts()
        if path == "/api/custom":
            data = self._body()
            cards = load_custom()
            card = data.get("card") or {}
            if not card.get("w"):
                return self._json({"ok": False, "error": "missing word"}, 400)
            key = card["w"].strip().lower()
            if any((c.get("w", "").strip().lower() == key) for c in cards):
                return self._json({"ok": True, "dup": True, "count": len(cards)})
            card["kid"] = "m%d" % int(time.time() * 1000)
            card["added"] = int(time.time())
            cards.append(card)
            save_custom(cards)
            return self._json({"ok": True, "count": len(cards), "kid": card["kid"]})
        if path == "/api/custom/delete":
            data = self._body()
            kid = data.get("kid")
            cards = [c for c in load_custom() if c.get("kid") != kid]
            save_custom(cards)
            return self._json({"ok": True, "count": len(cards)})
        self._json({"error": "not found"}, 404)

    def _tts(self):
        data = self._body()
        text = (data.get("text") or "").strip()
        if not text:
            return self._json({"error": "missing text"}, 400)
        voice = data.get("voice") or "bf_emma"
        try:
            speed = float(data.get("speed") or 0.95)
        except Exception:
            speed = 0.95
        speed = max(0.6, min(1.4, speed))
        payload = {"model": "kokoro", "input": text[:600], "voice": voice,
                   "response_format": "wav", "speed": speed}
        req = urllib.request.Request(
            KOKORO + "/v1/audio/speech",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                audio = r.read()
                ctype = r.headers.get("Content-Type", "audio/wav")
        except Exception as e:
            return self._json({"error": "TTS 不可用：%s" % e}, 503)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(audio)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(audio)

    def _lookup(self):
        data = self._body()
        word = (data.get("word") or "").strip()
        if not word:
            return self._json({"error": "missing word"}, 400)
        model = (data.get("model") or "").strip()
        context = (data.get("context") or "").strip()
        ctx = ""
        if context:
            ctx = "（该词出现在句子：%s）" % context[:160]
        try:
            if not model:
                tags = ollama_get("/api/tags", 3)
                names = [m.get("name", "") for m in tags.get("models", [])]
                prefer = [n for n in names if "qwen" in n.lower()] or names
                model = prefer[0] if prefer else ""
        except Exception as e:
            return self._json({"error": "Ollama 未连接：%s" % e, "ollama": False}, 503)
        if not model:
            return self._json({"error": "Ollama 中没有可用模型", "ollama": True}, 503)

        payload = {
            "model": model,
            "prompt": PROMPT.format(w=word, ctx=ctx),
            "stream": True,
            "think": False,
            "options": {"temperature": 0.25, "num_predict": 460, "top_p": 0.9},
        }
        req = urllib.request.Request(
            OLLAMA + "/api/generate",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        try:
            resp = urllib.request.urlopen(req, timeout=180)
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "ignore")[:300]
            return self._json({"error": "Ollama 请求失败 %s: %s" % (e.code, detail)}, 502)
        except Exception as e:
            return self._json({"error": "Ollama 未连接：%s" % e, "ollama": False}, 503)

        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Model", model)
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()

        def write_chunk(text):
            b = text.encode("utf-8")
            if not b:
                return
            self.wfile.write(b"%x\r\n" % len(b) + b + b"\r\n")
            self.wfile.flush()

        try:
            for line in resp:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line.decode("utf-8"))
                except Exception:
                    continue
                if obj.get("error"):
                    write_chunk("\n[错误] " + str(obj["error"]))
                    break
                piece = obj.get("response") or ""
                if piece:
                    write_chunk(piece)
                if obj.get("done"):
                    break
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            try:
                resp.close()
            except Exception:
                pass


def say(text):
    """在无控制台（pythonw）时也不报错。"""
    try:
        if sys.stdout is not None:
            print(text)
    except Exception:
        pass


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    port = int(args[0]) if args else DEFAULT_PORT
    srv = None
    for p in range(port, port + 12):
        try:
            srv = ThreadingHTTPServer(("127.0.0.1", p), Handler)
            port = p
            break
        except OSError:
            continue
    if srv is None:
        say("端口被占用，无法启动")
        sys.exit(1)
    url = "http://127.0.0.1:%d/" % port
    try:
        with open(RUNTIME_FILE, "w", encoding="utf-8") as f:
            json.dump({"pid": os.getpid(), "port": port, "url": url,
                       "started": int(time.time()), "python": sys.executable}, f)
    except Exception:
        pass
    say("=" * 52)
    say("  雅思词卡 已启动: %s" % url)
    say("  Ollama: %s" % OLLAMA)
    say("  后台运行中，关闭本窗口不影响使用")
    say("  停止服务：双击「停止词卡.bat」")
    say("=" * 52)
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        say("\n已停止")
    finally:
        try:
            with open(RUNTIME_FILE, encoding="utf-8") as f:
                same = json.load(f).get("pid") == os.getpid()
            if same:
                os.remove(RUNTIME_FILE)
        except Exception:
            pass


if __name__ == "__main__":
    main()

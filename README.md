# Words Card · 雅思词卡（IELTS Vocabulary 7298）

一个**完全本地运行**的雅思词卡网页应用：7298 张词卡，点一下就英音朗读，不认识的词交给本地 Ollama 讲解并直接存成自己的词卡。

- 词库：**[word-atlas](https://github.com/designfuchen/word-atlas)**（7298 词，CEFR A1–C2，19 个雅思主题）
- 6 个难度章节 + 19 个主题索引，顺序与原书一致
- 前端零依赖（原生 HTML/CSS/JS），后端只用 Python 标准库

> 词库来源与版权说明：本项目的词条数据来自开源词库 [designfuchen/word-atlas](https://github.com/designfuchen/word-atlas)，在此基础上整理成章节与主题结构。词库内容归原作者所有，使用时请遵守该仓库的许可条款。生成 `data/` 用的原书与词库源文件随仓库放在 `source/` 目录，仅供本地重新生成数据使用。

---

## 快速开始

### 1. 环境要求

| 依赖 | 是否必需 | 说明 |
| --- | --- | --- |
| Python 3.10+ | **必需** | 只用标准库，**无需 pip install**；Windows 安装时勾选 “Add python.exe to PATH” |
| 现代浏览器 | **必需** | Chrome / Edge / Firefox 均可 |
| [Ollama](https://ollama.com/) + `qwen3:8b` | 可选 | 查词库外的生词；缺失时点生词只提示“未收录” |
| [Kokoro TTS](https://github.com/remsky/Kokoro-FastAPI) | 可选 | 真正的英式发音；缺失时自动退回系统语音 |

Ollama 与 Kokoro 都按 OpenAI 兼容接口调用，默认地址：

- Ollama `http://127.0.0.1:11434`（可用环境变量 `OLLAMA_HOST` 覆盖）
- Kokoro `http://127.0.0.1:8880`（可用环境变量 `KOKORO_HOST` 覆盖）

### 2. 启动

**Windows（一键脚本）**

1. 双击 **`启动词卡.bat`** → 服务在后台启动并自动打开 <http://127.0.0.1:8765>，窗口一闪而过也正常。
2. （可选）需要查生词 / 英音时，先双击 **`启动依赖服务.bat`**，它执行 `docker start freelingo-ollama freelingo-kokoro`——容器名换成你自己的即可。
3. 停止服务：双击 **`停止词卡.bat`**（按 `runtime.json` 里的 pid 结束进程）。

**任意平台（命令行）**

```bash
python server.py          # 默认 8765，端口被占用会自动往后找
python server.py 9000     # 指定端口
```

`Ctrl+C` 结束。启动后页面右上角两个小圆点：绿 = Ollama 就绪，绿 = 英音就绪。

### 3. Docker 部署依赖服务（可选）

```bash
# 查词：Ollama + qwen3:8b
docker run -d --name freelingo-ollama -p 11434:11434 ollama/ollama
docker exec -it freelingo-ollama ollama pull qwen3:8b

# 英音：Kokoro TTS（OpenAI 兼容，端口 8880）
docker run -d --name freelingo-kokoro -p 8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu:latest
```

两个容器都不启动也能正常看卡、翻卡、搜索，只是没有英音和 AI 查词。

---

## 功能

| 操作 | 效果 |
| --- | --- |
| 点单词、音标、词旁的 🔊 | 英音朗读单词 |
| 点例句左侧的 🔊 | 朗读整句（点例句里的中文、空白处也一样） |
| 点例句 / 搭配 / 派生词 / 提示里的任意英文词 | 先朗读该词，再弹出小卡显示词性与中文释义 |
| 点搭配左侧的 🔊 | 朗读整条搭配 |
| 同一词再点一次，或点「跳到词卡 →」 | 跳到该词所在章节的那一张卡 |
| 词库外的词 | 提示「词库未收录」，点「用 Ollama 查询」流式返回音标/释义/短语/例句，可「＋ 创建词卡」存进「我的词卡」 |
| 左侧主题索引 | 19 个雅思主题，点词条跳转对应词卡 |
| 顶部搜索 | 支持英文单词与中文释义，回车/点击跳转 |
| ← → 键 | 上一张 / 下一张；进度条可拖动快速定位 |
| 「↩」/ `Backspace` / `Alt+←` | 回到跳转前那一张（跨章节、跨「我的词卡」都行，可多级回退） |
| 设置（⚙） | 发音引擎、Kokoro 音色（4 女 4 男英音）、语速、自动朗读、Ollama 模型 |

变形词自动还原：点 `improved` 命中 `improve`，点 `books` 命中 `book`。

---

## 目录结构

```
Words Card/
├─ 启动词卡.bat            后台启动服务（关窗口不退出）
├─ 停止词卡.bat            停止后台服务
├─ 启动依赖服务.bat        启动 Ollama + Kokoro 容器
├─ server.py               本地服务：静态文件 + Ollama/TTS 代理 + 我的词卡存储
├─ runtime.json            运行中才生成：pid / 端口 / 地址（不入库）
├─ index.html
├─ assets/style.css        样式（浅色/深色）
├─ assets/app.js           词卡、朗读、弹层、索引、搜索、返回跳转
├─ data/meta.json          章节与主题目录
├─ data/index.json         7298 词轻量索引（查词/搜索/主题索引）
├─ data/cards/c1..c6.json  各章完整词卡数据
├─ data/custom.json        我的词卡（Ollama 创建的，不入库）
├─ source/                 源数据（生成 data/ 的原料）
│  ├─ IELTS Vocabulary 7298.epub   词条原书
│  └─ word-atlas.json              word-atlas 词库（补近义/反义/提示）
├─ tools/start-card.ps1    启动逻辑（找 Python、后台拉起、探活、开浏览器）
├─ tools/stop-card.ps1     停止逻辑（按 runtime.json 里的 pid 结束）
└─ tools/build_data.py     从 EPUB + word-atlas.json 重新生成 data/
```

### HTTP 接口（server.py 自带）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | Ollama / Kokoro 就绪状态、可用模型、音色列表 |
| POST | `/api/lookup` | 流式查词（转发 Ollama `/api/generate`） |
| POST | `/api/tts` | 合成英音（转发 Kokoro `/v1/audio/speech`） |
| GET/POST/PUT | `/api/custom` | 读取 / 新增 / 覆盖「我的词卡」 |
| POST | `/api/custom/delete` | 删除「我的词卡」中的一条 |

---

## 重新生成数据

`data/` 已随仓库提供，一般不需要重跑。若要改源书再生成：

1. 源数据已在 `source/` 目录：`IELTS Vocabulary 7298.epub` 与 [word-atlas](https://github.com/designfuchen/word-atlas) 的 `word-atlas.json`
2. 直接运行（脚本会自动定位同级的 `source/` 与 `data/`）：

```bash
python tools/build_data.py
```

输出 `data/meta.json`、`data/index.json`、`data/cards/c1..c6.json`。

---

## 常见问题

- **提示找不到 Python**：安装 Python 3 时勾选 Add to PATH，或把 python.exe 放进 `%LOCALAPPDATA%\Programs\Python\Python3xx\`。
- **没有英音、只有机械音**：Kokoro 未启动，或系统缺 en-GB 语音；到 Windows「时间和语言 → 语音」添加英文（英国）语音。
- **端口被占用**：服务会自动往后找空闲端口，实际地址看 `runtime.json` 或启动窗口输出。
- **重启后 `runtime.json` 残留**：启动脚本会校验 pid 与端口，残留不影响使用；停止脚本也会自动清理。

## 致谢

词库：[designfuchen/word-atlas](https://github.com/designfuchen/word-atlas)
语音：[Kokoro](https://github.com/hexgrad/kokoro) · [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI)
查词：[Ollama](https://ollama.com/) · Qwen3
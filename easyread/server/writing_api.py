"""Writing drafts and GitHub paper imports."""
import json
import tempfile
from pathlib import Path
from urllib.parse import quote

from .. import github_tex
from ..app import config
from ..app.i18n import tr
from ..engines import engines
from ..library.store import dir_lock, read_json, write_json_atomic

POST = {"/api/writing", "/api/writing/revise", "/api/writing/github", "/api/writing/github/sync",
        "/api/import-github", "/api/import-github/files"}


def _pdf_writing(ws):
    paper = ws.load("paper") or {}
    reader = ws.load("reader") or {}
    blocks = {b["id"]: b for b in paper.get("blocks", [])}
    notes = []
    for note in (reader.get("notes") or {}).values():
        if note.get("deleted") or not (note.get("body") or "").strip():
            continue
        block = blocks.get(note.get("anchor"), {})
        page = block.get("page")
        context = note.get("quote") or block.get("en") or ""
        notes.append((f"第 {page} 页 " if page else "") + (f"「{context}」 " if context else "") + note["body"])
    general = (reader.get("paper_note") or {}).get("body")
    if general:
        notes.append(general)
    draft = read_json(ws.root / "writing.json")
    if draft is None and not ws.source_pdf.is_file():
        draft = {"text": "", "comment": "\n\n".join(notes)}
    if draft is None:
        import pdfplumber
        with pdfplumber.open(ws.source_pdf) as pdf:
            pages = []
            for i, page in enumerate(pdf.pages, 1):
                cache = ws.root / "extract" / f"page-{i:03d}.txt"
                pages.append(cache.read_text(encoding="utf-8") if cache.exists() else page.extract_text() or "")
        draft = {"text": "\n\n".join(t.strip() for t in pages if t.strip()), "comment": "\n\n".join(notes)}
    return {**draft, "notes": notes, "title": paper.get("meta", {}).get("title_en") or ws.id}



def get(handler, query):
    app = handler.app
    if "paper" in query:
        ws = app.lib.ws(query["paper"][0])
        if not ws:
            return handler._json(404, {"error": tr("没有这篇论文")})
        draft = _pdf_writing(ws)
    else:
        draft = read_json(app.lib.root / "writing.json", {})
    return handler._json(200, {"token": app.token, **draft})


def post(handler, path, q, body):
    lib = handler.app.lib
    if path == "/api/writing/github/sync":
        return handler._json(200, github_tex.sync(body))
    if path == "/api/writing/github":
        return handler._json(200, github_tex.fetch(body))
    if path in ("/api/writing", "/api/writing/revise"):
        draft = {key: body[key] for key in ("text", "comment", "suggestion")}
        if not all(isinstance(value, str) for value in draft.values()):
            raise ValueError(tr("稿件和批注需要是文本"))
        if path.endswith("/revise"):
            if not draft["text"].strip() or not draft["comment"].strip():
                raise ValueError(tr("请填写正文和修改意见"))
            prompt = ("你是写作编辑。按作者的批注修改稿件，保留原意、数据和未涉及的内容。"
                      "原稿如为 LaTeX，保留命令、公式、标签和引用，直接返回源码。沿用原稿语言，除非作者要求翻译。只返回完整修改稿。\n"
                      + json.dumps({"原稿": draft["text"], "批注": draft["comment"]}, ensure_ascii=False))
            with tempfile.TemporaryDirectory() as folder:
                suggestion = engines.run(config.load(), prompt, Path(folder)).strip()
            if not suggestion:
                raise ValueError(tr("写作引擎返回了空稿，请重试"))
            return handler._json(200, {"suggestion": suggestion})
        root = lib.root
        if "paper" in q:
            ws = lib.ws(q["paper"])
            if not ws:
                return handler._json(404, {"error": tr("没有这篇论文")})
            root = ws.root
        file = root / "writing.json"
        with dir_lock(root, ".writing.lock"):
            previous = read_json(file, {})
            version = previous.get("version", 0)
            if body["version"] != version:
                return handler._json(409, {"error": tr("另一页已保存新稿。请复制本页改动，再刷新。")})
            source = body.get("github", previous.get("github"))
            if source:
                draft["github"] = github_tex.source_info(source)
            write_json_atomic(file, {**draft, "version": version + 1})
        return handler._json(200, {"version": version + 1})

    if path == "/api/import-github/files":
        return handler._json(200, github_tex.fetch(body, (".pdf", ".tex")))
    source = None
    repo = github_tex.repo_name(body["repo"])
    branch = body["branch"]
    pdf = body.get("pdf")
    if body.get("tex"):
        source = github_tex.source_info({**body["tex"], "repo": repo, "branch": branch})
        tex = github_tex.fetch(source)["text"]
    if pdf:
        if not pdf["path"].lower().endswith(".pdf"):
            raise ValueError(tr("请选择 PDF 文件"))
        data = github_tex.blob_bytes(repo, pdf["blob"])
        if not data.startswith(b"%PDF-"):
            raise ValueError(tr("这个文件不是 PDF。若使用 Git LFS，请先下载实际 PDF。"))
        path_in_repo = pdf["path"]
    elif source:
        data = github_tex.compile_pdf(source)
        path_in_repo = source["path"]
    else:
        raise ValueError(tr("请选择 PDF 或主 LaTeX 文件"))
    name = Path(path_in_repo).with_suffix(".pdf").name
    meta = {"url": f"https://github.com/{repo}/blob/{quote(branch, safe='')}/{quote(path_in_repo)}"}
    ws, fresh = lib.create_from_pdf(data, name, meta)
    linked = False
    if source:
        file = ws.root / "writing.json"
        with dir_lock(ws.root, ".writing.lock"):
            if not file.exists():
                write_json_atomic(file, {"text": tex, "comment": "", "suggestion": "",
                                         "github": source, "version": 1})
                linked = True
    return handler._import_result(ws, fresh, bool(body.get("translate", True)), body.get("scope"),
                                  read=bool(body.get("read")), model=str(body.get("model") or ""),
                                  target=str(body.get("target") or ""), translation_extra=body.get("translation_extra", ""),
                                  linked=linked)

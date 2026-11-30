"""从 GitHub 指定分支读取 LaTeX 源文件。"""
import base64
import io
import os
import json
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

from .app.i18n import tr


def repo_name(repo):
    repo = repo.strip().rstrip("/").removesuffix(".git")
    repo = repo.removeprefix("https://github.com/")
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo, re.ASCII) or any(
        part in (".", "..") for part in repo.split("/")
    ):
        raise ValueError(tr("请输入 GitHub 仓库首页链接或 owner/repo"))
    return repo


def request(endpoint, accept="application/vnd.github+json", payload=None):
    gh = shutil.which("gh")
    if gh:
        args = [gh, "api", "--hostname", "github.com", "-H", "Accept: " + accept, endpoint]
        if payload is not None:
            args += ["--method", "PUT", "--input", "-"]
        result = subprocess.run(args, input=json.dumps(payload).encode() if payload else None,
                                capture_output=True, timeout=30)
        if result.returncode == 0:
            return result.stdout
        if payload is not None:
            raise ValueError(tr("GitHub 提交失败：{error}", error=result.stderr.decode(errors="replace").strip()))
    if payload is not None:
        raise ValueError(tr("推送需要登录 GitHub CLI（gh auth login）。"))
    try:
        req = Request("https://api.github.com/" + endpoint, headers={"Accept": accept, "User-Agent": "EasyRead"})
        with urlopen(req, timeout=30) as response:
            return response.read()
    except OSError as exc:
        raise ValueError(tr("无法读取仓库。请检查仓库、分支和本机 gh 的访问权限。{error}", error=exc)) from exc


def fetch(body, extensions=(".tex",)):
    repo = repo_name(body.get("repo", ""))
    sha = body.get("blob")
    if sha is None:
        ref = body.get("branch", "").strip()
        if not ref:
            ref = json.loads(request(f"repos/{repo}"))["default_branch"]
        endpoint = f"repos/{repo}/git/trees/{quote(ref, safe='')}?recursive=1"
    else:
        return {"text": blob_bytes(repo, sha).decode("utf-8-sig")}
    tree = json.loads(request(endpoint))
    files = [{"path": f["path"], "blob": f["sha"]} for f in tree["tree"]
             if f["type"] == "blob" and f.get("mode") != "120000" and f["path"].lower().endswith(extensions)]
    return {"repo": repo, "branch": ref, "files": files, "truncated": tree.get("truncated", False)}

def blob_bytes(repo, sha):
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError(tr("请重新选择文件"))
    return request(f"repos/{repo_name(repo)}/git/blobs/{sha}", "application/vnd.github.raw+json")


def source_info(source):
    repo = repo_name(source["repo"])
    branch, path, blob = (source[k] for k in ("branch", "path", "blob"))
    if not branch or not path.lower().endswith(".tex") or any(
        part in ("", ".", "..") for part in path.split("/")
    ) or not re.fullmatch(r"[0-9a-f]{40}", blob):
        raise ValueError(tr("请重新关联 GitHub 源文件"))
    return {"repo": repo, "branch": branch, "path": path, "blob": blob}


def sync(body):
    source = source_info(body["source"])
    repo, branch, path, base = (source[k] for k in ("repo", "branch", "path", "blob"))
    endpoint = f"repos/{repo}/contents/{quote(path, safe='/')}"
    remote = json.loads(request(endpoint + "?ref=" + quote(branch, safe="")))
    if remote["type"] != "file":
        raise ValueError(tr("远端路径已不是源文件"))
    head = remote["sha"]
    text = fetch({"repo": repo, "blob": head})["text"].replace("\r\n", "\n").replace("\r", "\n")
    if body["action"] == "pull":
        original = text if base == head else fetch({"repo": repo, "blob": base})["text"]
        return {"text": text, "source": {**source, "blob": head},
                "baseText": original.replace("\r\n", "\n").replace("\r", "\n")}
    if body["action"] != "push":
        raise ValueError(tr("无法识别同步操作"))
    if body["text"] == text:
        return {"source": {**source, "blob": head}}
    if base != head:
        raise ValueError(tr("GitHub 上已有新版本。本地稿已保留，请先拉取查看。"))
    result = json.loads(request(endpoint, payload={
        "branch": branch, "sha": head, "message": f"Update {path} from EasyRead",
        "content": base64.b64encode(body["text"].encode()).decode("ascii"),
    }))
    return {"source": {**source, "blob": result["content"]["sha"]}, "commit": result["commit"]["sha"]}

def compile_pdf(source):
    """构建 GitHub 上的 LaTeX 项目，供现有阅读和翻译流程使用。"""
    latexmk = shutil.which("latexmk") or "/Library/TeX/texbin/latexmk"
    if not Path(latexmk).is_file():
        raise ValueError(tr("请安装 TeX Live 或 MacTeX（需要 latexmk）。"))
    repo, branch, path, blob = (source[k] for k in ("repo", "branch", "path", "blob"))
    commit = json.loads(request(f"repos/{repo}/commits/{quote(branch, safe='')}"))["sha"]
    archive = request(f"repos/{repo}/zipball/{commit}", "application/zip")
    original = blob_bytes(repo, blob)
    with tempfile.TemporaryDirectory(prefix="easyread-tex-") as folder, zipfile.ZipFile(io.BytesIO(archive)) as project:
        root = Path(folder)
        if sum(entry.file_size for entry in project.infolist()) > 500 * 1024 * 1024:
            raise ValueError(tr("仓库解压后超过 500 MB。"))
        for entry in project.infolist():
            relative = Path(entry.filename).parts[1:]
            if entry.is_dir() or not relative or ".." in relative:
                continue
            destination = root.joinpath(*relative)
            destination.parent.mkdir(parents=True, exist_ok=True)
            with project.open(entry) as src, destination.open("wb") as dst:
                shutil.copyfileobj(src, dst)
        main = root / path
        if not main.is_file() or main.read_bytes() != original:
            raise ValueError(tr("分支上的主文件已更新，请重新查找文件。"))
        directive = re.search(rb"^%\s*!TEX\s+(?:program|TS-program)\s*=\s*(xelatex|lualatex)\b",
                              original[:4000], re.I | re.M)
        mode = {b"xelatex": "-xelatex", b"lualatex": "-lualatex"}.get(
            directive[1].lower() if directive else b"", "-pdf")
        env = {**os.environ, "PATH": str(Path(latexmk).parent) + os.pathsep + os.environ.get("PATH", ""),
               "openin_any": "p", "openout_any": "p"}
        output = Path(tempfile.mkdtemp(prefix=".easyread-build-", dir=main.parent))
        args = [latexmk, "-norc", mode, "-no-shell-escape", "-interaction=nonstopmode",
                "-halt-on-error", "-outdir=" + output.name, "./" + main.name]
        try:
            result = subprocess.run(args, cwd=main.parent, env=env, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True, errors="replace", timeout=120)
        except subprocess.TimeoutExpired as exc:
            raise ValueError(tr("LaTeX 编译超过两分钟。请检查主文件和依赖。")) from exc
        pdf = output / (main.stem + ".pdf")
        if result.returncode or not pdf.is_file():
            lines = result.stdout.splitlines()
            error = next((line for line in lines if line.startswith(("!", "./"))), "")
            raise ValueError(tr("LaTeX 编译失败。请确认选的是主 .tex 文件。") + (" " + error if error else ""))
        return pdf.read_bytes()

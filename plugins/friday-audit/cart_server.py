#!/usr/bin/env python3
"""Interactive Friday Audit Cart web server (127.0.0.1:9127).

Serves a dark-mode Russian UI where the user selects weekly audit recommendations
into a cart and clicks "Установить выбранное", triggering Hermes (DeepSeek V4.1 Flash)
to apply only the chosen items.
"""

from __future__ import annotations

import json
import subprocess
import threading
import time
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

AUDITS_DIR = Path.home() / ".agents" / "audits"
RUN_AUDIT_SCRIPT = Path(__file__).resolve().parent / "run_audit.py"
HERMES_BIN = str(Path.home() / ".local" / "bin" / "hermes")
HOST = "127.0.0.1"
PORT = 9127

JOBS: dict[str, dict[str, Any]] = {}
JOBS_LOCK = threading.Lock()

HTML_PAGE = """<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Корзина пятничного аудита — Hermes</title>
<style>
  :root { --bg:#0d1017; --card:#161b26; --border:#273043; --text:#e6edf7; --muted:#93a1b8; --accent:#5b8cff; --good:#2ecc71; --warn:#f1c40f; --bad:#e74c3c; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text); padding:24px 16px 110px; }
  .wrap { max-width:960px; margin:0 auto; }
  header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; margin-bottom:18px; }
  h1 { margin:0; font-size:22px; }
  .sub { color:var(--muted); font-size:14px; margin-top:4px; }
  .controls { display:flex; gap:8px; align-items:center; }
  select, button { font:inherit; border-radius:10px; border:1px solid var(--border); background:var(--card); color:var(--text); padding:9px 14px; cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; font-weight:600; }
  button.primary:disabled { opacity:.45; cursor:not-allowed; }
  .summary { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:16px; margin-bottom:18px; line-height:1.5; }
  .grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap:14px; }
  .item { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:15px; display:flex; flex-direction:column; gap:10px; transition:border-color .15s; }
  .item.in-cart { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent) inset; }
  .item.applied { opacity:.65; }
  .meta { display:flex; flex-wrap:wrap; gap:6px; font-size:12px; }
  .pill { padding:2px 8px; border-radius:999px; background:#232b3d; color:var(--muted); }
  .pill.high { background:rgba(46,204,113,.15); color:var(--good); }
  .pill.risk-high { background:rgba(231,76,60,.18); color:var(--bad); }
  .pill.risk-medium { background:rgba(241,196,15,.16); color:var(--warn); }
  .pill.done { background:rgba(46,204,113,.2); color:var(--good); }
  .title { font-weight:650; font-size:15px; line-height:1.35; }
  .why { color:var(--muted); font-size:13.5px; line-height:1.45; flex:1; }
  details { font-size:12px; color:var(--muted); }
  pre { background:#090c12; padding:10px; border-radius:8px; overflow:auto; white-space:pre-wrap; font-size:12px; }
  .cartbar { position:fixed; left:0; right:0; bottom:0; background:rgba(13,16,23,.95); backdrop-filter:blur(8px); border-top:1px solid var(--border); padding:14px 18px; }
  .cartbar-inner { max-width:960px; margin:0 auto; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
  .jobs { margin-top:22px; display:flex; flex-direction:column; gap:10px; }
  .job { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:12px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Корзина пятничного аудита</h1>
      <div class="sub">DeepSeek V4.1 Flash проверяет сервер каждую пятницу — выбери улучшения и установи одной кнопкой через Hermes</div>
    </div>
    <div class="controls">
      <select id="reportSelect"></select>
      <button id="runAuditBtn">Запустить аудит сейчас</button>
    </div>
  </header>

  <div id="summary" class="summary">Загрузка отчётов…</div>
  <div id="items" class="grid"></div>
  <div id="jobs" class="jobs"></div>
</div>

<div class="cartbar">
  <div class="cartbar-inner">
    <div id="cartCount">В корзине: 0</div>
    <div class="controls">
      <button id="clearCartBtn">Очистить</button>
      <button id="applyBtn" class="primary" disabled>Установить выбранное через Hermes</button>
    </div>
  </div>
</div>

<script>
let reports = [];
let current = null;
const cart = new Set();

function apiPath(p) {
  const base = window.location.pathname.endsWith('/') ? window.location.pathname : window.location.pathname + '/';
  return base.replace(/\\/+$/, '') + p;
}

async function refresh() {
  const res = await fetch(apiPath('/api/reports'));
  const data = await res.json();
  reports = data.reports || [];
  const sel = document.getElementById('reportSelect');
  const prevId = current ? current.id : null;
  sel.innerHTML = reports.map(r => `<option value="${r.id}">${r.date} (${(r.items||[]).length} предл.)</option>`).join('');
  if (reports.length === 0) {
    document.getElementById('summary').textContent = 'Отчётов пока нет. Нажми «Запустить аудит сейчас».';
    document.getElementById('items').innerHTML = '';
  } else {
    current = reports.find(r => r.id === prevId) || reports[0];
    sel.value = current.id;
    renderCurrent();
  }
  renderJobs(data.jobs || []);
}

function renderCurrent() {
  if (!current) return;
  document.getElementById('summary').innerHTML = `<strong>Аудит ${current.date}</strong> (${current.model || 'deepseek-v4.1-flash'})<br>${current.summary || ''}`;
  const applied = new Set(current.applied_ids || []);
  const grid = document.getElementById('items');
  grid.innerHTML = (current.items || []).map(it => {
    const inCart = cart.has(it.id);
    const isDone = applied.has(it.id);
    return `
      <div class="item ${inCart ? 'in-cart' : ''} ${isDone ? 'applied' : ''}">
        <div class="meta">
          <span class="pill">${it.category || 'Общее'}</span>
          <span class="pill ${it.impact === 'high' ? 'high' : ''}">эффект: ${it.impact || '-'}</span>
          <span class="pill risk-${it.risk || 'low'}">риск: ${it.risk || '-'}</span>
          ${isDone ? '<span class="pill done">установлено</span>' : ''}
        </div>
        <div class="title">${it.id}: ${it.title}</div>
        <div class="why">${it.why || ''}</div>
        <details><summary>Что сделает Hermes</summary><pre>${(it.apply_prompt || '').replace(/</g, '&lt;')}</pre></details>
        <button onclick="toggleCart('${it.id}')" ${isDone ? 'disabled' : ''}>${isDone ? 'Уже применено' : (inCart ? '✓ В корзине (убрать)' : '+ В корзину')}</button>
      </div>`;
  }).join('');
  updateCartBar();
}

function toggleCart(id) {
  if (cart.has(id)) cart.delete(id); else cart.add(id);
  renderCurrent();
}

function updateCartBar() {
  document.getElementById('cartCount').textContent = `В корзине: ${cart.size}`;
  document.getElementById('applyBtn').disabled = cart.size === 0 || !current;
}

function renderJobs(jobs) {
  const el = document.getElementById('jobs');
  if (!jobs.length) { el.innerHTML = ''; return; }
  el.innerHTML = '<h3>Задачи выполнения</h3>' + jobs.map(j => `
    <div class="job">
      <div><strong>${j.kind}</strong> · статус: <code>${j.status}</code> · ${j.title || ''}</div>
      ${j.output ? `<pre>${j.output.replace(/</g, '&lt;')}</pre>` : ''}
    </div>`).join('');
}

document.getElementById('reportSelect').addEventListener('change', e => {
  current = reports.find(r => r.id === e.target.value) || null;
  cart.clear();
  renderCurrent();
});

document.getElementById('clearCartBtn').addEventListener('click', () => {
  cart.clear();
  renderCurrent();
});

document.getElementById('runAuditBtn').addEventListener('click', async () => {
  await fetch(apiPath('/api/run-audit'), { method: 'POST' });
  refresh();
});

document.getElementById('applyBtn').addEventListener('click', async () => {
  if (!current || cart.size === 0) return;
  const ids = Array.from(cart);
  cart.clear();
  updateCartBar();
  await fetch(apiPath('/api/apply'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ report_id: current.id, item_ids: ids })
  });
  refresh();
});

refresh();
setInterval(refresh, 5000);
</script>
</body>
</html>
"""


def _load_reports() -> list[dict[str, Any]]:
    AUDITS_DIR.mkdir(parents=True, exist_ok=True)
    out: list[dict[str, Any]] = []
    for p in sorted(AUDITS_DIR.glob("20*.json"), reverse=True):
        try:
            out.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            continue
    return out


def _start_job(kind: str, title: str, fn) -> str:
    jid = uuid.uuid4().hex[:8]
    with JOBS_LOCK:
        JOBS[jid] = {"id": jid, "kind": kind, "title": title, "status": "running", "started_at": time.time(), "output": ""}

    def _runner() -> None:
        try:
            output = fn()
            with JOBS_LOCK:
                JOBS[jid]["status"] = "done"
                JOBS[jid]["output"] = output[-12000:]
        except Exception as exc:
            with JOBS_LOCK:
                JOBS[jid]["status"] = "failed"
                JOBS[jid]["output"] = str(exc)

    threading.Thread(target=_runner, daemon=True).start()
    return jid


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, payload: dict[str, Any], code: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_HEAD(self) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path).path
        if parsed.endswith("/api/reports"):
            with JOBS_LOCK:
                jobs = sorted(JOBS.values(), key=lambda x: x["started_at"], reverse=True)[:10]
            self._send_json({"reports": _load_reports(), "jobs": jobs})
            return
        raw = HTML_PAGE.encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self) -> None:
        parsed = urlparse(self.path).path
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            data = json.loads(body.decode("utf-8"))
        except Exception:
            data = {}

        if parsed.endswith("/api/run-audit"):
            def _run() -> str:
                proc = subprocess.run([str(RUN_AUDIT_SCRIPT)], capture_output=True, text=True, timeout=300, check=False)
                if proc.returncode != 0:
                    raise RuntimeError(proc.stderr or proc.stdout or f"exit {proc.returncode}")
                return proc.stdout

            jid = _start_job("audit", "Запуск пятничного аудита (DeepSeek V4.1 Flash)", _run)
            self._send_json({"ok": True, "job_id": jid})
            return

        if parsed.endswith("/api/apply"):
            report_id = str(data.get("report_id") or "")
            item_ids = [str(x) for x in (data.get("item_ids") or [])]
            report_path = AUDITS_DIR / f"{report_id}.json"
            if not report_path.exists() or not item_ids:
                self._send_json({"ok": False, "error": "Report or items not found"}, code=400)
                return

            report = json.loads(report_path.read_text(encoding="utf-8"))
            selected = [it for it in report.get("items", []) if it.get("id") in item_ids]
            if not selected:
                self._send_json({"ok": False, "error": "No matching items"}, code=400)
                return

            prompt_lines = [
                f"Кирилл выбрал в корзине пятничного аудита ({report_id}) следующие пункты для установки. Выполни их аккуратно, проверь результат и кратко отчитайся по-русски:",
                "",
            ]
            for it in selected:
                prompt_lines.append(f"- {it['id']} ({it['title']}): {it.get('apply_prompt', it.get('why', ''))}")
            full_prompt = "\n".join(prompt_lines)

            def _apply() -> str:
                proc = subprocess.run(
                    [HERMES_BIN, "-z", full_prompt, "--reasoning", "max", "--accept-hooks"],
                    capture_output=True,
                    text=True,
                    timeout=600,
                    check=False,
                )
                if proc.returncode != 0:
                    raise RuntimeError(proc.stderr or proc.stdout or f"hermes exited {proc.returncode}")
                cur = json.loads(report_path.read_text(encoding="utf-8"))
                applied = set(cur.get("applied_ids") or [])
                applied.update(item_ids)
                cur["applied_ids"] = sorted(applied)
                report_path.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")
                return proc.stdout

            jid = _start_job("apply", f"Установка {', '.join(item_ids)}", _apply)
            self._send_json({"ok": True, "job_id": jid})
            return

        self._send_json({"ok": False, "error": "Not found"}, code=404)

    def log_message(self, format: str, *args: object) -> None:
        return


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()

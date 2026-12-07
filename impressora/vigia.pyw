"""Vigia da impressora: fica sempre ligado (sem janela) e cuida do agente.

- A cada poucos segundos confere se o agente (porta 9101) está de pé; se caiu, liga de novo.
- Atende o botão do sistema, só neste computador (127.0.0.1, porta do vigia = porta do
  agente + 1, ou "porta_vigia" no config.json) e só para as origens do config.json:
      GET  /status     -> {"ok": true, "agente": true|false}
      POST /ligar      -> liga o agente se estiver parado
      POST /reiniciar  -> encerra o agente e liga de novo (cura impressora/agente travado)
- Só uma cópia roda por vez (se a porta já estiver em uso, esta sai calada).

Começa com o Windows (python registrar-botao.py inicio) ou com um duplo clique em
iniciar-impressora.bat. Registra o que faz em vigia.log.
"""
import datetime
import json
import re
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PASTA = Path(__file__).resolve().parent
CFG = json.loads((PASTA / "config.json").read_text(encoding="utf-8"))
PORTA_AGENTE = int(CFG["porta"])
PORTA = int(CFG.get("porta_vigia", PORTA_AGENTE + 1))
ORIGENS = set(CFG.get("origens_permitidas", []))
HOSTS = {f"localhost:{PORTA}", f"127.0.0.1:{PORTA}"}
CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008

_trava = threading.Lock()
_ultimo_inicio = 0.0


def diario(texto):
    try:
        with open(PASTA / "vigia.log", "a", encoding="utf-8") as f:
            f.write(f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S} {texto}\n")
    except OSError:
        pass


def porta_aberta(porta):
    s = socket.socket()
    s.settimeout(0.5)
    try:
        return s.connect_ex(("127.0.0.1", porta)) == 0
    finally:
        s.close()


def python_com_console():
    exe = Path(sys.executable)
    return str(exe.with_name("python.exe")) if exe.name.lower() == "pythonw.exe" else str(exe)


def pids_do_agente():
    """PIDs que estão escutando a porta do agente (lido do netstat)."""
    r = subprocess.run(["netstat", "-ano", "-p", "tcp"], capture_output=True, text=True,
                       creationflags=CREATE_NO_WINDOW, timeout=15)
    pids = set()
    for linha in r.stdout.splitlines():
        m = re.search(rf"127\.0\.0\.1:{PORTA_AGENTE}\s+\S+\s+LISTENING\s+(\d+)", linha)
        if m:
            pids.add(int(m.group(1)))
    return pids


def iniciar_agente():
    global _ultimo_inicio
    with _trava:
        if porta_aberta(PORTA_AGENTE):
            return True
        with open(PASTA / "agente.log", "ab") as log:
            subprocess.Popen([python_com_console(), "agente.py"], cwd=str(PASTA),
                             stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                             creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS)
        _ultimo_inicio = time.time()
        diario("agente iniciado")
        for _ in range(20):
            if porta_aberta(PORTA_AGENTE):
                return True
            time.sleep(0.5)
        diario("agente NÃO subiu em 10 s (veja agente.log)")
        return False


def encerrar_agente():
    for pid in pids_do_agente():
        subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True,
                       creationflags=CREATE_NO_WINDOW, timeout=15)
        diario(f"agente (pid {pid}) encerrado")
    for _ in range(20):
        if not porta_aberta(PORTA_AGENTE):
            break
        time.sleep(0.25)


def laco_vigia():
    while True:
        try:
            if not porta_aberta(PORTA_AGENTE) and time.time() - _ultimo_inicio > 5:
                diario("agente parado: ligando de novo")
                iniciar_agente()
        except Exception as e:
            diario(f"erro no vigia: {e!r}")
        time.sleep(3)


class Handler(BaseHTTPRequestHandler):
    server_version = "VigiaImpressora/1.0"

    def log_message(self, fmt, *args):
        pass

    def _barrar(self):
        origem = self.headers.get("Origin")
        if self.headers.get("Host") not in HOSTS or (origem is not None and origem not in ORIGENS):
            self._json(403, {"ok": False, "erro": "não permitido"})
            return True
        return False

    def _cors(self):
        origem = self.headers.get("Origin")
        if origem and origem in ORIGENS:
            self.send_header("Access-Control-Allow-Origin", origem)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def _json(self, status, obj):
        corpo = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(corpo)))
        self._cors()
        self.end_headers()
        self.wfile.write(corpo)

    def do_OPTIONS(self):
        if self._barrar():
            return
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()

    def do_GET(self):
        if self._barrar():
            return
        if self.path == "/status":
            return self._json(200, {"ok": True, "agente": porta_aberta(PORTA_AGENTE)})
        self._json(404, {"ok": False, "erro": "não encontrado"})

    def do_POST(self):
        if self._barrar():
            return
        if self.path == "/ligar":
            return self._json(200, {"ok": iniciar_agente(), "agente": porta_aberta(PORTA_AGENTE)})
        if self.path == "/reiniciar":
            diario("reinício pedido pelo botão")
            encerrar_agente()
            return self._json(200, {"ok": iniciar_agente(), "agente": porta_aberta(PORTA_AGENTE)})
        self._json(404, {"ok": False, "erro": "não encontrado"})


def main():
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", PORTA), Handler)
    except OSError:
        return  # já existe um vigia rodando
    diario(f"vigia ligado (porta {PORTA}, vigiando {PORTA_AGENTE})")
    threading.Thread(target=laco_vigia, daemon=True).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()

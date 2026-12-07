"""Agente local de impressão térmica.

Escuta somente em 127.0.0.1 e repassa bytes ESC/POS para a impressora
configurada em config.json. Windows: win32print. Linux/macOS: `lp -o raw`.

Uso:  python agente.py
"""
import base64
import binascii
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import escpos

PASTA = Path(__file__).resolve().parent
CFG = json.loads((PASTA / "config.json").read_text(encoding="utf-8"))
PORTA = int(CFG["porta"])
IMPRESSORA = CFG["impressora"]
MAX_BYTES = int(CFG.get("max_bytes", 65536))
COLUNAS = int(CFG.get("colunas", 48))
CODEPAGE = CFG.get("codepage", "cp850")

# A página de teste servida pelo próprio agente também é uma origem válida.
ORIGENS = set(CFG.get("origens_permitidas", [])) | {
    f"http://localhost:{PORTA}",
    f"http://127.0.0.1:{PORTA}",
}
HOSTS = {f"localhost:{PORTA}", f"127.0.0.1:{PORTA}"}

_trava_impressao = threading.Lock()
SERVIDOR = None  # preenchido em main(); usado pelo /desligar


# ---------- impressão ----------

def _imprimir_windows(dados: bytes):
    import win32print

    h = win32print.OpenPrinter(IMPRESSORA)
    try:
        win32print.StartDocPrinter(h, 1, ("Cupom", None, "RAW"))
        win32print.StartPagePrinter(h)
        win32print.WritePrinter(h, dados)
        win32print.EndPagePrinter(h)
        win32print.EndDocPrinter(h)
    finally:
        win32print.ClosePrinter(h)


def _imprimir_cups(dados: bytes):
    # Lista de argumentos (sem shell): o nome vem apenas do config.json.
    subprocess.run(
        ["lp", "-d", IMPRESSORA, "-o", "raw"],
        input=dados, check=True, timeout=15, capture_output=True,
    )


def imprimir(dados: bytes):
    with _trava_impressao:
        if sys.platform == "win32":
            _imprimir_windows(dados)
        else:
            _imprimir_cups(dados)


# ---------- servidor HTTP ----------

DEMOS = {
    "teste": lambda: escpos.cupom_teste(COLUNAS, CODEPAGE),
    "pedido": lambda: escpos.cupom_pedido(escpos.DEMO_PEDIDO, COLUNAS, CODEPAGE),
    "fechamento": lambda: escpos.cupom_fechamento(escpos.DEMO_FECHAMENTO, COLUNAS, CODEPAGE),
}


class Handler(BaseHTTPRequestHandler):
    server_version = "AgenteImpressora/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("[agente] " + (fmt % args) + "\n")

    # -- utilidades --
    def _origem_ok(self):
        origem = self.headers.get("Origin")
        return origem is None or origem in ORIGENS

    def _host_ok(self):
        return self.headers.get("Host") in HOSTS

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

    def _barrar(self):
        """Retorna True (e já responde) se Host ou Origin não forem aceitos."""
        if not self._host_ok():
            self._json(403, {"ok": False, "erro": "host não permitido"})
            return True
        if not self._origem_ok():
            self._json(403, {"ok": False, "erro": "origem não permitida"})
            return True
        return False

    # -- métodos --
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
            self._json(200, {"ok": True, "impressora": IMPRESSORA,
                             "plataforma": sys.platform})
        elif self.path in ("/", "/teste.html"):
            corpo = (PASTA / "teste.html").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(corpo)))
            self.end_headers()
            self.wfile.write(corpo)
        else:
            self._json(404, {"ok": False, "erro": "não encontrado"})

    def do_POST(self):
        if self._barrar():
            return
        if self.path == "/desligar":  # botão "Desligar" do sistema (só origens permitidas)
            self._json(200, {"ok": True})
            threading.Thread(target=SERVIDOR.shutdown, daemon=True).start()
            return
        if self.path.startswith("/demo/"):
            nome = self.path[len("/demo/"):]
            if nome not in DEMOS:
                return self._json(404, {"ok": False, "erro": "demo desconhecida"})
            return self._executar(DEMOS[nome]())
        if self.path == "/imprimir":
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                return self._json(415, {"ok": False, "erro": "use application/json"})
            try:
                tam = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return self._json(400, {"ok": False, "erro": "Content-Length inválido"})
            if tam <= 0 or tam > MAX_BYTES * 2:  # base64 é ~33% maior
                return self._json(413, {"ok": False, "erro": "tamanho inválido"})
            try:
                dados = base64.b64decode(json.loads(self.rfile.read(tam))["dados_b64"],
                                         validate=True)
            except (KeyError, ValueError, binascii.Error, TypeError):
                return self._json(400, {"ok": False, "erro": "JSON inválido"})
            if not dados or len(dados) > MAX_BYTES:
                return self._json(413, {"ok": False, "erro": "dados fora do limite"})
            return self._executar(dados)
        self._json(404, {"ok": False, "erro": "não encontrado"})

    def _executar(self, dados: bytes):
        try:
            imprimir(dados)
        except Exception as e:  # impressora offline, fila inexistente etc.
            sys.stderr.write(f"[agente] falha ao imprimir: {e!r}\n")
            return self._json(502, {"ok": False, "erro": "falha ao imprimir; "
                                    "verifique se a impressora está ligada"})
        self._json(200, {"ok": True, "bytes": len(dados)})


def main():
    global SERVIDOR
    srv = SERVIDOR = ThreadingHTTPServer(("127.0.0.1", PORTA), Handler)
    print(f"Agente de impressão em http://localhost:{PORTA}  "
          f"(impressora: {IMPRESSORA})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

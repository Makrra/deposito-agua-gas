"""Confere se tudo está pronto para o agente de impressão e explica, em
português simples, o que fazer quando algo falta. Usado pelo
iniciar-impressora.bat. Sai com código 0 (pode iniciar) ou 1 (ajuste algo)."""
import json
import os
import socket
import subprocess
import sys

AQUI = os.path.dirname(os.path.abspath(__file__))


def ok(msg):
    print(f"  [OK] {msg}")


def erro(msg):
    print(f"  [ATENCAO] {msg}")
    return 1


def main():
    with open(os.path.join(AQUI, "config.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    nome, porta = cfg["impressora"], int(cfg["porta"])
    falhas = 0

    if sys.platform == "win32":
        try:
            import win32print
        except ImportError:
            print("  Instalando o componente de impressao do Windows (so na primeira vez)...")
            r = subprocess.run([sys.executable, "-m", "pip", "install", "pywin32"])
            if r.returncode != 0:
                return erro("Nao consegui instalar o pywin32. Verifique a internet e tente de novo.")
            import win32print
        ok("Componente de impressao do Windows instalado")

        nomes = [p[2] for p in win32print.EnumPrinters(2)]
        if nome in nomes:
            ok(f"Impressora '{nome}' encontrada")
        else:
            falhas += erro(f"A impressora '{nome}' nao esta instalada neste computador.")
            print("     Impressoras que o Windows conhece:")
            for n in nomes:
                print(f"       - {n}")
            print("     Ligue/instale a impressora ou troque o nome em impressora/config.json.")

    s = socket.socket()
    try:
        s.bind(("127.0.0.1", porta))
        ok(f"Porta {porta} livre")
    except OSError:
        falhas += erro(f"A porta {porta} ja esta em uso. O agente talvez ja esteja aberto em outra janela.")
    finally:
        s.close()
    return 1 if falhas else 0


if __name__ == "__main__":
    sys.exit(main())

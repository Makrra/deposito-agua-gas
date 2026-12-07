"""Liga o agente da impressora SEM abrir janela preta. Chamado pelo botão
"Ligar impressora" do sistema (protocolo depositoimpressora://, registrado
uma vez por registrar-botao.py) — também dá para abrir com duplo clique.

- Se o agente já está ligado, não faz nada.
- Confere o componente do Windows e a impressora; se faltar algo, mostra uma
  janelinha em português explicando (em vez de falhar calado).
- Liga o agente em segundo plano e guarda o que ele escreve em agente.log.

Só liga o agente local; não recebe nem usa nenhum dado do endereço que o
chamou. Para desligar: botão "Desligar" do sistema ou encerre o "python.exe"
no Gerenciador de Tarefas.
"""
import ctypes
import datetime
import json
import socket
import subprocess
import sys
import time
from pathlib import Path

PASTA = Path(__file__).resolve().parent
CREATE_NO_WINDOW = 0x08000000
DETACHED_PROCESS = 0x00000008


def aviso(texto):
    ctypes.windll.user32.MessageBoxW(0, texto, "Impressora do sistema", 0x30)


def diario(texto):
    """Anota em ligar.log o que aconteceu (ajuda a achar o motivo se não ligar)."""
    try:
        with open(PASTA / "ligar.log", "a", encoding="utf-8") as f:
            f.write(f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S} {texto}\n")
    except OSError:
        pass


def iniciar_fora_do_navegador(py):
    """Cria o processo do agente pelo próprio Windows (WMI), e não como filho
    deste script. Quando o navegador abre o programa, ele pode encerrar todos os
    processos filhos assim que o programa termina; criado pelo WMI, o agente
    fica independente e continua ligado. Sem janela; a saída vai para agente.log."""
    comando = f'cmd.exe /c ""{py}" agente.py >> agente.log 2>&1"'
    ps = ("$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly "
          "-Property @{ShowWindow=[uint16]0}; "
          "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments "
          "@{CommandLine=$env:CMD_AGENTE; CurrentDirectory=$env:DIR_AGENTE; ProcessStartupInformation=$si}; "
          "if ($r -eq $null) { exit 99 }; exit [int]$r.ReturnValue")
    import os
    env = dict(os.environ, CMD_AGENTE=comando, DIR_AGENTE=str(PASTA))
    r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps],
                       env=env, creationflags=CREATE_NO_WINDOW, capture_output=True, timeout=30)
    diario(f"WMI Create -> código {r.returncode} {r.stderr.decode('utf-8', 'replace').strip()[:200]}")
    return r.returncode == 0


def porta_aberta(porta):
    s = socket.socket()
    s.settimeout(0.5)
    try:
        return s.connect_ex(("127.0.0.1", porta)) == 0
    finally:
        s.close()


def python_com_console():
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe":
        exe = exe.with_name("python.exe")
    return str(exe)


def main():
    cfg = json.loads((PASTA / "config.json").read_text(encoding="utf-8"))
    porta, nome = int(cfg["porta"]), cfg["impressora"]
    diario(f"chamado ({' '.join(sys.argv[1:])})")
    if porta_aberta(porta):
        diario("agente já estava ligado")
        return  # já está ligada

    py = python_com_console()
    try:
        import win32print
    except ImportError:
        r = subprocess.run([py, "-m", "pip", "install", "pywin32"],
                           creationflags=CREATE_NO_WINDOW, capture_output=True)
        try:
            import win32print
        except ImportError:
            aviso("Não consegui instalar o componente de impressão do Windows "
                  "(pywin32).\n\nVerifique a internet e tente de novo.")
            return

    nomes = [p[2] for p in win32print.EnumPrinters(2)]
    if nome not in nomes:
        aviso(f"A impressora '{nome}' não está instalada neste computador.\n\n"
              "Ligue/instale a impressora ou troque o nome em impressora/config.json.\n\n"
              "Impressoras que o Windows conhece:\n- " + "\n- ".join(nomes))
        return

    ok = False
    try:
        if iniciar_fora_do_navegador(py):
            for _ in range(10):  # só vale se a porta realmente abrir
                if porta_aberta(porta):
                    ok = True
                    break
                time.sleep(0.5)
    except Exception as e:  # PowerShell/WMI indisponível: usa o jeito simples
        diario(f"WMI falhou: {e!r}")
    if not ok:
        with open(PASTA / "agente.log", "ab") as log:
            subprocess.Popen([py, "agente.py"], cwd=str(PASTA), stdin=subprocess.DEVNULL,
                             stdout=log, stderr=log,
                             creationflags=CREATE_NO_WINDOW | DETACHED_PROCESS)
        diario("iniciado pelo jeito simples (Popen)")

    for _ in range(20):  # até ~10 s para o agente subir
        if porta_aberta(porta):
            diario("agente ligado")
            return
        time.sleep(0.5)
    aviso("O agente da impressora não iniciou.\n\nVeja o arquivo impressora/agente.log "
          "ou abra iniciar-impressora.bat para ver a mensagem de erro.")


if __name__ == "__main__":
    main()

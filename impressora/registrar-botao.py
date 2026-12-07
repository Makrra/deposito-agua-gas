"""Registra (uma vez por computador) o endereço depositoimpressora:// no Windows,
para que o botão "Ligar impressora" do sistema consiga abrir o ligar.pyw.

Só escreve na área do usuário atual (HKEY_CURRENT_USER\\Software\\Classes);
não precisa de administrador e não mexe em nada do sistema.

Uso:    python registrar-botao.py          (registra)
        python registrar-botao.py remover  (desfaz)
        python registrar-botao.py inicio          (liga a impressora ao abrir o Windows)
        python registrar-botao.py remover-inicio  (desfaz a partida automática)
Se a pasta do sistema mudar de lugar, rode de novo.
"""
import sys
import winreg
from pathlib import Path

PASTA = Path(__file__).resolve().parent
CHAVE = r"Software\Classes\depositoimpressora"


def pythonw():
    exe = Path(sys.executable)
    return str(exe.with_name("pythonw.exe")) if exe.name.lower() == "python.exe" else str(exe)


def registrar():
    comando = f'"{pythonw()}" "{PASTA / "ligar.pyw"}" "%1"'
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, CHAVE) as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "URL:Impressora do sistema")
        winreg.SetValueEx(k, "URL Protocol", 0, winreg.REG_SZ, "")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, CHAVE + r"\shell\open\command") as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, comando)
    # Registro "de aplicativo": faz o Windows listar este programa como o que atende o
    # endereço (alguns navegadores só reconhecem o protocolo assim).
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\DepositoImpressora.URL") as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, "URL:Impressora do sistema")
        winreg.SetValueEx(k, "URL Protocol", 0, winreg.REG_SZ, "")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\Classes\DepositoImpressora.URL\shell\open\command") as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, comando)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\DepositoImpressora\Capabilities") as k:
        winreg.SetValueEx(k, "ApplicationName", 0, winreg.REG_SZ, "Impressora do sistema")
        winreg.SetValueEx(k, "ApplicationDescription", 0, winreg.REG_SZ, "Liga o agente de impressão do Depósito")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\DepositoImpressora\Capabilities\URLAssociations") as k:
        winreg.SetValueEx(k, "depositoimpressora", 0, winreg.REG_SZ, "DepositoImpressora.URL")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\RegisteredApplications") as k:
        winreg.SetValueEx(k, "DepositoImpressora", 0, winreg.REG_SZ, r"Software\DepositoImpressora\Capabilities")
    print("Pronto. O botão 'Ligar impressora' do sistema já pode abrir o agente neste computador.")
    print("Comando registrado:", comando)


def remover():
    for sub in (r"\shell\open\command", r"\shell\open", r"\shell", ""):
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, CHAVE + sub)
        except FileNotFoundError:
            pass
    for caminho in (r"Software\Classes\DepositoImpressora.URL\shell\open\command",
                    r"Software\Classes\DepositoImpressora.URL\shell\open",
                    r"Software\Classes\DepositoImpressora.URL\shell",
                    r"Software\Classes\DepositoImpressora.URL",
                    r"Software\DepositoImpressora\Capabilities\URLAssociations",
                    r"Software\DepositoImpressora\Capabilities",
                    r"Software\DepositoImpressora"):
        try:
            winreg.DeleteKey(winreg.HKEY_CURRENT_USER, caminho)
        except FileNotFoundError:
            pass
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\RegisteredApplications", 0, winreg.KEY_SET_VALUE) as k:
            winreg.DeleteValue(k, "DepositoImpressora")
    except FileNotFoundError:
        pass
    print("Registro removido.")


RUN = r"Software\Microsoft\Windows\CurrentVersion\Run"
NOME_RUN = "DepositoImpressora"


def inicio_com_windows(ligar):
    """Liga (ou desliga) a partida automática do agente quando o Windows abre."""
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN, 0, winreg.KEY_SET_VALUE) as k:
        if ligar:
            comando = f'"{pythonw()}" "{PASTA / "vigia.pyw"}"'
            winreg.SetValueEx(k, NOME_RUN, 0, winreg.REG_SZ, comando)
            print("Pronto. A impressora vai ligar sozinha quando o Windows abrir.")
        else:
            try:
                winreg.DeleteValue(k, NOME_RUN)
            except FileNotFoundError:
                pass
            print("Partida automática removida.")


if __name__ == "__main__":
    if sys.platform != "win32":
        sys.exit("Só para Windows.")
    arg = sys.argv[1:]
    if arg == ["inicio"]:
        inicio_com_windows(True)
    elif arg == ["remover-inicio"]:
        inicio_com_windows(False)
    elif arg == ["remover"]:
        remover()
    else:
        registrar()

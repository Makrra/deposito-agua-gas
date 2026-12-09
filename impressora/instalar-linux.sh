#!/usr/bin/env bash
# Instala o vigia da impressora como serviço do Linux (systemd).
#   - liga sozinho quando o computador liga (sem ninguém abrir terminal);
#   - o vigia liga o agente e o religa se cair;
#   - o botão "Reiniciar impressora" do sistema passa a funcionar.
#
# Uso (dentro da pasta impressora/, como usuário comum, NÃO use sudo antes):
#     bash instalar-linux.sh            instala e liga
#     bash instalar-linux.sh remover    desliga e remove o serviço
set -u

SERVICO="deposito-impressora"
ARQ="/etc/systemd/system/${SERVICO}.service"
PASTA="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
USUARIO="$(id -un)"

if [ "$(id -u)" -eq 0 ]; then
  echo "Rode sem sudo: bash instalar-linux.sh (o script pede a senha quando precisar)."
  exit 1
fi

if [ "${1:-}" = "remover" ]; then
  sudo systemctl disable --now "$SERVICO" 2>/dev/null
  sudo rm -f "$ARQ"
  sudo systemctl daemon-reload
  echo "Serviço removido."
  exit 0
fi

# 1) Python 3.7 ou mais novo (o agente usa recursos do 3.7)
PY=""
for c in python3.8 python3.9 python3.10 python3.11 python3.12 python3; do
  p="$(command -v "$c" 2>/dev/null)" || continue
  if "$p" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)' 2>/dev/null; then
    PY="$p"; break
  fi
done
if [ -z "$PY" ]; then
  echo "ERRO: não achei Python 3.7 ou mais novo. Instale o python3.8 e rode de novo."
  exit 1
fi
echo "Python: $PY ($("$PY" --version 2>&1))"

# 2) Comandos de que o vigia precisa
for cmd in lp ss; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "ERRO: falta o comando '$cmd' (sudo apt install cups-client iproute2)."; exit 1; }
done

# 3) A fila da impressora precisa existir com o nome do config.json
FILA="$("$PY" -c 'import json,sys; print(json.load(open(sys.argv[1]))["impressora"])' "$PASTA/config.json")"
if lpstat -p "$FILA" >/dev/null 2>&1; then
  echo "Impressora '$FILA': ok"
else
  echo "AVISO: a fila '$FILA' não existe no CUPS. O serviço vai ligar, mas não imprime até ela existir."
fi

# 4) Cria o serviço
sudo tee "$ARQ" >/dev/null <<EOF
[Unit]
Description=Vigia da impressora termica (Deposito do Mago)
After=network.target cups.service
Wants=cups.service

[Service]
Type=simple
User=$USUARIO
WorkingDirectory=$PASTA
ExecStart=$PY $PASTA/vigia.pyw
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "$SERVICO"
sudo systemctl restart "$SERVICO"

# 5) Confere
sleep 4
PORTA="$("$PY" -c 'import json,sys; c=json.load(open(sys.argv[1])); print(c.get("porta_vigia", int(c["porta"])+1))' "$PASTA/config.json")"
if curl -fsS "http://127.0.0.1:${PORTA}/status" >/dev/null 2>&1; then
  echo "OK: vigia no ar (porta ${PORTA}). Ele liga o agente sozinho."
  echo "Ele liga com o computador. Para conferir: systemctl status $SERVICO"
else
  echo "ERRO: o vigia não respondeu. Veja: systemctl status $SERVICO   e   $PASTA/vigia.log"
  exit 1
fi

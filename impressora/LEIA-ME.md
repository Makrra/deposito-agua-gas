# Impressora térmica (80 mm) do PWA

O PWA monta os bytes do cupom (`../impressora.js`) e entrega a um **agente local** (`agente.py`) que roda no computador onde a impressora está ligada. O servidor (Supabase/GitHub Pages) nunca fala com a impressora, então funciona com o sistema na nuvem.

## No computador da impressora

1. Python 3 instalado. No Windows, a biblioteca `pywin32` (`pip install pywin32`); no Linux/macOS o agente usa `lp -o raw`.
2. Em `config.json`, confira `impressora` (nome exato da impressora no sistema), `porta` (9101) e `origens_permitidas`. `https://makrra.github.io` já cobre qualquer endereço de página dentro desse domínio.
3. Dentro desta pasta: `python agente.py`. Deve aparecer "Agente de impressão em http://localhost:9101".
4. Abra `http://localhost:9101` para a página de teste (imprime cupons de demonstração).
5. No app, botão da impressora no cabeçalho: ativar, informar o endereço do agente e escolher se imprime sozinho ao criar o pedido e ao fechar o caixa. Essa configuração fica **neste aparelho** (navegador).

> Se o sistema Flask antigo (`../legado-flask/impressora/`) também usar a porta 9101, rode só um dos dois agentes por vez.

## Vigia e botão "Reiniciar impressora" (Windows)

O **vigia** (`vigia.pyw`) é um programa pequeno, sem janela, que fica sempre ligado: religa o agente sozinho em até ~5 s se ele cair e atende o botão **Reiniciar impressora** da tela da impressora (porta do agente + 1, ou `porta_vigia` no `config.json`; só neste computador e só para as origens permitidas). O botão não abre programa pelo navegador: só fala com o vigia pela rede, então funciona em qualquer navegador.

**Uma vez por computador:** `python registrar-botao.py inicio` (o vigia passa a ligar junto com o Windows). Para desfazer: `python registrar-botao.py remover-inicio`. Alternativa manual: duplo clique em `iniciar-impressora.bat` (liga o vigia; pode fechar a janela). Se o botão avisar que o programa não está ativo, é o vigia que não está rodando: duplo clique no `.bat`. Registros em `vigia.log` e `agente.log`.

## Linux (Mint/Ubuntu): serviço que liga sozinho

1. Cadastre a impressora no CUPS com o **mesmo nome do `config.json`** (`MDK-081`), modelo
   **Raw** (ou *Generic Text-Only*). Teste: `printf 'Teste\n\n\n\x1dV\x00' | lp -d MDK-081 -o raw`.
2. Precisa de Python 3.7+ (no Mint 19: `sudo apt install python3.8`, via PPA deadsnakes) e
   `cups-client`.
3. Na pasta `impressora/`, **sem sudo**: `bash instalar-linux.sh`. Ele cria o serviço
   `deposito-impressora` (systemd), que liga com o computador, liga o agente, o religa se
   cair e atende o botão **Reiniciar impressora** do sistema (mesmo vigia do Windows).
4. Conferir: `systemctl status deposito-impressora` e os arquivos `vigia.log` / `agente.log`.
5. Remover: `bash instalar-linux.sh remover`.

### Jeito antigo (não usado mais pela tela): botão por protocolo

O botão antigo chamava `depositoimpressora://ligar` → `ligar.pyw`; o Edge deste computador não o abriu.

O navegador não abre programas sozinho, então o botão chama o endereço `depositoimpressora://ligar`, que o Windows entrega ao `ligar.pyw` (liga o agente em segundo plano, sem janela, e confere o Python/pywin32 e a impressora; se faltar algo, mostra uma janelinha em português). O agente é criado pelo próprio Windows (WMI), e não como filho do navegador: assim ele **não é encerrado** quando o navegador termina de abrir o programa. O que o agente escreve fica em `agente.log`; o que o `ligar.pyw` fez, em `ligar.log` (veja aqui se o botão não ligar).

**Uma vez por computador** (só na conta do usuário, sem administrador): `python registrar-botao.py`. Para desfazer: `python registrar-botao.py remover`. Se a pasta do sistema mudar de lugar, rode de novo.

**Ligar sozinha com o Windows** (recomendado; o botão fica como reserva): `python registrar-botao.py inicio`. Para desfazer: `python registrar-botao.py remover-inicio`.

Na primeira vez o navegador pergunta se pode abrir o programa: marque "sempre permitir". O `iniciar-impressora.bat` continua valendo como alternativa (com janela). O botão "Desligar" usa `POST /desligar` do agente (só aceita as origens da lista).

## O que o agente garante

- Escuta só em `127.0.0.1`.
- Recusa (403) pedido com `Origin` ou `Host` fora da lista, 415 se não for JSON, 400 se o JSON/base64 for inválido, 413 se passar do tamanho.
- Falha de impressora vira erro 502 com mensagem simples; nunca derruba o app.

## Cupons

- **Pedido do balcão:** número, data, cliente e endereço (sem telefone do cliente), itens, total, pagamento e situação.
- **Via do entregador:** sem preço, total nem pagamento; com cliente, endereço, entregador, itens e situação da entrega. A linha automática "Múltiplo: ..." (que tem valores) é removida.
- **Fechamento de caixa:** troco, dinheiro recebido, suprimentos, sangrias, esperado, contado e diferença.
- Pedido imprime balcão + via do entregador em um único envio (2 cortes).

## Testes

```
node --test impressora/cupons.test.js
```

Cobrem a codificação cp850 (acentos), moeda, quebra de linha, e o conteúdo de cada cupom. A impressão física e a página de teste precisam ser conferidas com a impressora ligada.

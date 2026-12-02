# Impressora térmica (80 mm) do PWA

O PWA monta os bytes do cupom (`../impressora.js`) e entrega a um **agente local** (`agente.py`) que roda no computador onde a impressora está ligada. O servidor (Supabase/GitHub Pages) nunca fala com a impressora, então funciona com o sistema na nuvem.

## No computador da impressora

1. Python 3 instalado. No Windows, a biblioteca `pywin32` (`pip install pywin32`); no Linux/macOS o agente usa `lp -o raw`.
2. Em `config.json`, confira `impressora` (nome exato da impressora no sistema), `porta` (9101) e `origens_permitidas`. `https://makrra.github.io` já cobre qualquer endereço de página dentro desse domínio.
3. Dentro desta pasta: `python agente.py`. Deve aparecer "Agente de impressão em http://localhost:9101".
4. Abra `http://localhost:9101` para a página de teste (imprime cupons de demonstração).
5. No app, botão da impressora no cabeçalho: ativar, informar o endereço do agente e escolher se imprime sozinho ao criar o pedido e ao fechar o caixa. Essa configuração fica **neste aparelho** (navegador).

> Se o sistema Flask antigo (`../legado-flask/impressora/`) também usar a porta 9101, rode só um dos dois agentes por vez.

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

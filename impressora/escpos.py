"""Montagem de cupons ESC/POS para impressora térmica de 80 mm.

Módulo sem dependências externas. Usado pelo agente local (cupons de teste)
e, na integração, importado pelo Flask para gerar os bytes de pedido e
fechamento de caixa.
"""
import textwrap

ESC = b"\x1b"
GS = b"\x1d"

# Número da tabela de caracteres (ESC t n) para cada codepage suportada.
TABELAS = {"cp437": 0, "cp850": 2, "cp860": 3, "cp858": 19}


def dinheiro(valor):
    """Formata 1234.5 como 'R$ 1.234,50'."""
    texto = f"{float(valor):,.2f}"
    return "R$ " + texto.replace(",", "X").replace(".", ",").replace("X", ".")


class Cupom:
    def __init__(self, colunas=48, codepage="cp850"):
        if codepage not in TABELAS:
            raise ValueError(f"codepage não suportada: {codepage}")
        self.colunas = colunas
        self.codepage = codepage
        self._buf = bytearray(ESC + b"@" + ESC + b"t" + bytes([TABELAS[codepage]]))

    def _enc(self, texto):
        return texto.encode(self.codepage, errors="replace")

    def texto(self, texto="", negrito=False, centro=False, grande=False):
        """Escreve um texto, quebrando linhas que excedem a largura."""
        largura = self.colunas // 2 if grande else self.colunas
        linhas = textwrap.wrap(str(texto), largura) or [""]
        for linha in linhas:
            if centro:
                linha = linha.center(largura)
            self._buf += ESC + b"E" + (b"\x01" if negrito else b"\x00")
            self._buf += GS + b"!" + (b"\x11" if grande else b"\x00")
            self._buf += self._enc(linha) + b"\n"
        self._buf += ESC + b"E\x00" + GS + b"!\x00"
        return self

    def linha(self, char="-"):
        self._buf += self._enc(char * self.colunas) + b"\n"
        return self

    def colunas_lr(self, esquerda, direita, negrito=False):
        """Texto à esquerda e à direita na mesma linha."""
        esquerda, direita = str(esquerda), str(direita)
        espaco = self.colunas - len(direita) - 1
        if len(esquerda) > espaco:
            esquerda = esquerda[: max(espaco, 0)]
        linha = esquerda.ljust(self.colunas - len(direita)) + direita
        self._buf += ESC + b"E" + (b"\x01" if negrito else b"\x00")
        self._buf += self._enc(linha) + b"\n" + ESC + b"E\x00"
        return self

    def avancar_e_cortar(self, linhas=4):
        self._buf += b"\n" * linhas + GS + b"V\x00"
        return self

    def bytes(self):
        return bytes(self._buf)


def _cabecalho(c, empresa):
    c.texto(empresa.get("nome", ""), negrito=True, centro=True, grande=True)
    if empresa.get("telefone"):
        c.texto(empresa["telefone"], centro=True)
    c.linha("=")


def cupom_teste(colunas=48, codepage="cp850"):
    c = Cupom(colunas, codepage)
    c.texto(f"TESTE DE IMPRESSAO ({codepage})", negrito=True, centro=True)
    c.linha()
    c.texto("Acentos: ação, é, ç, ã, õ, ü, ê, í, ó, ú")
    c.texto("Moeda: " + dinheiro(1234.56))
    c.texto(("0123456789" * 6)[:colunas])
    return c.avancar_e_cortar().bytes()


def cupom_pedido(d, colunas=48, codepage="cp850"):
    """d: {empresa:{nome,telefone}, numero, data, cliente:{nome,telefone,endereco},
    itens:[{nome,qtd,preco}], pagamento, total, observacao}"""
    c = Cupom(colunas, codepage)
    _cabecalho(c, d.get("empresa", {}))
    c.texto(f"PEDIDO Nº {d.get('numero', '')}", negrito=True)
    c.texto(f"Data: {d.get('data', '')}")
    cli = d.get("cliente", {})
    c.linha()
    c.texto(f"Cliente: {cli.get('nome', '')}", negrito=True)
    if cli.get("telefone"):
        c.texto(f"Tel: {cli['telefone']}")
    if cli.get("endereco"):
        c.texto(f"Endereço: {cli['endereco']}")
    c.linha()
    for it in d.get("itens", []):
        subtotal = it["qtd"] * it["preco"]
        c.texto(it["nome"])
        c.colunas_lr(f"  {it['qtd']} x {dinheiro(it['preco'])}", dinheiro(subtotal))
    c.linha()
    c.colunas_lr("TOTAL", dinheiro(d.get("total", 0)), negrito=True)
    if d.get("pagamento"):
        c.texto(f"Pagamento: {d['pagamento']}")
    if d.get("observacao"):
        c.linha()
        c.texto(f"Obs: {d['observacao']}")
    return c.avancar_e_cortar().bytes()


def cupom_fechamento(d, colunas=48, codepage="cp850"):
    """d: {empresa, data_abertura, data_fechamento, operador, abertura,
    vendas_por_forma:{forma:valor}, sangrias:[{motivo,valor}],
    saldo_esperado, saldo_contado, diferenca}"""
    c = Cupom(colunas, codepage)
    _cabecalho(c, d.get("empresa", {}))
    c.texto("FECHAMENTO DE CAIXA", negrito=True, centro=True)
    c.linha()
    c.texto(f"Operador: {d.get('operador', '')}")
    c.texto(f"Abertura:   {d.get('data_abertura', '')}")
    c.texto(f"Fechamento: {d.get('data_fechamento', '')}")
    c.linha()
    c.colunas_lr("Valor de abertura", dinheiro(d.get("abertura", 0)))
    c.texto("Vendas por forma de pagamento", negrito=True)
    total_vendas = 0
    for forma, valor in d.get("vendas_por_forma", {}).items():
        c.colunas_lr(f"  {forma}", dinheiro(valor))
        total_vendas += valor
    c.colunas_lr("Total de vendas", dinheiro(total_vendas), negrito=True)
    sangrias = d.get("sangrias", [])
    if sangrias:
        c.texto("Sangrias", negrito=True)
        for s in sangrias:
            c.colunas_lr(f"  {s['motivo']}", "-" + dinheiro(s["valor"]))
    c.linha()
    c.colunas_lr("Saldo esperado", dinheiro(d.get("saldo_esperado", 0)))
    c.colunas_lr("Saldo contado", dinheiro(d.get("saldo_contado", 0)))
    c.colunas_lr("DIFERENÇA", dinheiro(d.get("diferenca", 0)), negrito=True)
    return c.avancar_e_cortar().bytes()


# Dados fictícios usados pelo agente nos testes.
DEMO_EMPRESA = {"nome": "DEPOSITO TESTE", "telefone": "(84) 99999-0000"}

DEMO_PEDIDO = {
    "empresa": DEMO_EMPRESA,
    "numero": 1234,
    "data": "24/11/2026 14:32",
    "cliente": {
        "nome": "João da Conceição",
        "telefone": "(84) 98888-7777",
        "endereco": "Rua das Acácias, 120, Bairro Nova Esperança",
    },
    "itens": [
        {"nome": "Garrafão de água 20L", "qtd": 2, "preco": 12.00},
        {"nome": "Botijão de gás 13kg", "qtd": 1, "preco": 125.00},
    ],
    "pagamento": "Pix",
    "total": 149.00,
    "observacao": "Entregar no portão azul.",
}

DEMO_FECHAMENTO = {
    "empresa": DEMO_EMPRESA,
    "operador": "Maria",
    "data_abertura": "24/11/2026 08:00",
    "data_fechamento": "24/11/2026 18:05",
    "abertura": 100.00,
    "vendas_por_forma": {"Dinheiro": 850.00, "Pix": 1320.50, "Cartão": 640.00},
    "sangrias": [{"motivo": "Pagamento fornecedor", "valor": 500.00}],
    "saldo_esperado": 450.00,
    "saldo_contado": 445.00,
    "diferenca": -5.00,
}

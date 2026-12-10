// Impressão de cupons em térmica de 80 mm (ESC/POS) pelo agente local.
//
// O PWA monta os bytes do cupom aqui mesmo, a partir dos dados do Supabase, e
// entrega ao agente (impressora/agente.py), que roda no computador onde a
// impressora está ligada e responde só em 127.0.0.1. O servidor nunca fala
// com a impressora, então funciona com o sistema na nuvem.
//
// Parte pura (cupons) não depende do navegador e é testada com Node; a parte
// de tela/rede só roda quando existe `window`.
(function (global) {
  'use strict';

  const COLUNAS = 48; // papel de 80 mm, fonte A
  const ESC = 0x1b;
  const GS = 0x1d;

  // ------------------------------------------------------------------
  // cp850 (a térmica imprime acentos do português com esta tabela)
  // Bytes 0x80..0xFF, na ordem. Gerada a partir do codec cp850 do Python.
  // ------------------------------------------------------------------
  const CP850_ALTO =
    'ÇüéâäàåçêëèïîìÄÅ' +
    'ÉæÆôöòûùÿÖÜø£Ø×ƒ' +
    'áíóúñÑªº¿®¬½¼¡«»' +
    '░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
    '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤' +
    'ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀' +
    'ÓßÔÒõÕµþÞÚÛÙýÝ¯´' +
    '­±‗¾¶§÷¸°¨·¹³²■ ';

  const MAPA_CP850 = new Map();
  for (let i = 0; i < CP850_ALTO.length; i++) MAPA_CP850.set(CP850_ALTO[i], 0x80 + i);

  // Caracteres comuns em texto digitado que o cp850 não tem.
  const SUBSTITUICOES = {
    '—': '-', '–': '-', '‘': "'", '’': "'", '“': '"', '”': '"',
    '…': '...', '€': 'EUR', ' ': ' ', '•': '*',
  };

  /** Texto -> array de bytes cp850. O que não existir na tabela vira '?'. */
  function codificar(texto) {
    const bytes = [];
    for (const ch of String(texto ?? '')) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x20 && cp < 0x7f) { bytes.push(cp); continue; }
      if (MAPA_CP850.has(ch)) { bytes.push(MAPA_CP850.get(ch)); continue; }
      if (SUBSTITUICOES[ch] !== undefined) { bytes.push(...codificar(SUBSTITUICOES[ch])); continue; }
      bytes.push(cp === 0x09 || cp === 0x0a || cp === 0x0d ? 0x20 : 0x3f);
    }
    return bytes;
  }

  // ------------------------------------------------------------------
  // Formatação
  // ------------------------------------------------------------------
  function moeda(v) {
    const n = Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const [inteiro, frac] = Math.abs(n).toFixed(2).split('.');
    return (n < 0 ? '-' : '') + 'R$ ' + inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + frac;
  }

  function moedaSinal(v) {
    const n = Number(v || 0);
    return (n < 0 ? '-' : '+') + moeda(Math.abs(n));
  }

  /** ISO (ou Date) -> 'dd/mm/aaaa hh:mm' no horário local do aparelho. */
  function dataHora(valor) {
    if (!valor) return '';
    const d = valor instanceof Date ? valor : new Date(valor);
    if (isNaN(d)) return String(valor);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /** Quebra o texto em linhas de até `largura` colunas, sem cortar palavras. */
  function quebrar(texto, largura) {
    const saida = [];
    for (const paragrafo of String(texto ?? '').split(/\r?\n/)) {
      let linha = '';
      for (let palavra of paragrafo.split(/\s+/).filter(Boolean)) {
        while (palavra.length > largura) { // palavra maior que a linha: corta
          if (linha) { saida.push(linha); linha = ''; }
          saida.push(palavra.slice(0, largura));
          palavra = palavra.slice(largura);
        }
        if (!linha) linha = palavra;
        else if ((linha + ' ' + palavra).length <= largura) linha += ' ' + palavra;
        else { saida.push(linha); linha = palavra; }
      }
      saida.push(linha);
    }
    return saida.length ? saida : [''];
  }

  // ------------------------------------------------------------------
  // Construtor de cupom ESC/POS
  // ------------------------------------------------------------------
  class Cupom {
    constructor(colunas = COLUNAS) {
      this.colunas = colunas;
      // ESC @ (reset) + ESC t 2 (tabela cp850)
      this.buf = [ESC, 0x40, ESC, 0x74, 0x02];
    }

    _negrito(on) { this.buf.push(ESC, 0x45, on ? 1 : 0); }

    texto(texto = '', { negrito = false, centro = false, grande = false, recuo = 0 } = {}) {
      const largura = (grande ? Math.floor(this.colunas / 2) : this.colunas) - recuo;
      for (let linha of quebrar(texto, largura)) {
        if (recuo) linha = ' '.repeat(recuo) + linha;
        if (centro) linha = ' '.repeat(Math.max(0, Math.floor((largura - linha.length) / 2))) + linha;
        this._negrito(negrito);
        this.buf.push(GS, 0x21, grande ? 0x11 : 0x00); // GS ! n: tamanho
        this.buf.push(...codificar(linha), 0x0a);
      }
      this._negrito(false);
      this.buf.push(GS, 0x21, 0x00);
      return this;
    }

    linha(ch = '-') {
      this.buf.push(...codificar(ch.repeat(this.colunas)), 0x0a);
      return this;
    }

    /** Texto à esquerda e à direita na mesma linha. */
    colunasLR(esq, dir, negrito = false) {
      esq = String(esq); dir = String(dir);
      const espaco = this.colunas - dir.length - 1;
      if (esq.length > espaco) esq = esq.slice(0, Math.max(espaco, 0));
      this._negrito(negrito);
      this.buf.push(...codificar(esq.padEnd(this.colunas - dir.length) + dir), 0x0a);
      this._negrito(false);
      return this;
    }

    avancarECortar(linhas = 4) {
      this.buf.push(...new Array(linhas).fill(0x0a), GS, 0x56, 0x00); // GS V 0: corte
      return this;
    }

    bytes() { return Uint8Array.from(this.buf); }
  }

  function cabecalho(c, empresa) {
    c.texto((empresa && empresa.nome) || 'Depósito do Mago', { negrito: true, centro: true, grande: true });
    if (empresa && empresa.telefone) c.texto(empresa.telefone, { centro: true });
    c.linha('=');
  }

  // ------------------------------------------------------------------
  // Cupons
  // ------------------------------------------------------------------

  /** Cupom de teste: confere acentos, moeda e largura de 48 colunas. */
  function montarCupomTeste(empresa) {
    const c = new Cupom();
    cabecalho(c, empresa);
    c.texto('TESTE DE IMPRESSÃO', { negrito: true, centro: true });
    c.linha();
    c.texto('Acentos: ação, é, ç, ã, õ, ü, ê, í, ó, ú');
    c.texto('Moeda: ' + moeda(1234.56));
    c.texto('0123456789'.repeat(5).slice(0, COLUNAS));
    return c.avancarECortar().bytes();
  }

  /**
   * d: { empresa:{nome,telefone}, numero, data, cliente:{nome,endereco},
   *      entregador, itens:[{nome, qtd, preco, tipo, detalhes:[str]}], total,
   *      pagamento, situacao, observacao }
   * (o telefone do cliente não é impresso)
   */
  function montarCupomPedido(d) {
    const c = new Cupom();
    cabecalho(c, d.empresa);
    c.texto(`PEDIDO Nº ${d.numero}`, { negrito: true });
    c.texto(`Data: ${d.data}`);
    const cli = d.cliente || {};
    c.linha();
    c.texto(`Cliente: ${cli.nome || ''}`, { negrito: true });
    if (cli.endereco) c.texto(`Endereço: ${cli.endereco}`);
    if (d.entregador) c.texto(`Entregador: ${d.entregador}`);
    c.linha();
    // Itens com respiro: linha em branco entre eles, nome em negrito e o tipo
    // (Troca / Venda do vasilhame...) entre parênteses ao lado de qtd x valor.
    for (const it of d.itens || []) {
      c.texto(it.nome, { negrito: true });
      const esq = `  ${it.qtd} x ${moeda(it.preco)}${it.tipo ? ` (${it.tipo})` : ''}`;
      const dir = moeda(it.qtd * it.preco);
      if (esq.length > c.colunas - dir.length - 1) { c.texto(esq); c.colunasLR('', dir); } // não cabe na linha: valor desce
      else c.colunasLR(esq, dir);
      for (const det of it.detalhes || []) c.texto(det, { recuo: 2 });
      c.texto('');
    }
    c.linha();
    c.colunasLR('TOTAL', moeda(d.total), true);
    if (d.pagamento) c.texto(`Pagamento: ${d.pagamento}`);
    if (d.situacao) c.texto(d.situacao, { negrito: true });
    if (d.observacao) {
      c.linha();
      c.texto(`Obs: ${d.observacao}`);
    }
    return c.avancarECortar().bytes();
  }

  /**
   * Via do entregador: mesmos dados do pedido, mas sem preços, total nem
   * situação de pagamento, e com os dados da entrega em destaque.
   * d: o mesmo dicionário de montarCupomPedido, mais { entrega:{situacao, dataEntrega} }.
   */
  function montarCupomEntrega(d) {
    const c = new Cupom();
    cabecalho(c, d.empresa);
    c.texto('VIA DO ENTREGADOR', { negrito: true, centro: true });
    c.texto(`PEDIDO Nº ${d.numero}`, { negrito: true, centro: true });
    c.texto(`Data: ${d.data}`);
    const cli = d.cliente || {};
    c.linha();
    c.texto('DADOS DA ENTREGA', { negrito: true });
    c.texto(`Cliente: ${cli.nome || ''}`, { negrito: true });
    c.texto(`Endereço: ${cli.endereco || 'não informado'}`, { negrito: true });
    c.texto(`Entregador: ${d.entregador || 'não definido'}`);
    const entrega = d.entrega || {};
    if (entrega.situacao) c.texto(`Situação: ${entrega.situacao}`);
    if (entrega.dataEntrega) c.texto(`Entregue em: ${entrega.dataEntrega}`);
    c.linha();
    c.texto('ITENS', { negrito: true });
    for (const it of d.itens || []) {
      c.texto(`${it.qtd}x ${it.nome}`, { negrito: true });
      // tipo (Troca / Venda do vasilhame...) numa linha abaixo, como antes
      for (const det of [it.tipo, ...(it.detalhes || [])].filter(Boolean)) c.texto(det, { recuo: 3 });
      c.texto('');
    }
    // No pagamento múltiplo o app grava na observação uma linha automática
    // ("Múltiplo: Dinheiro R$ ... + Pix R$ ..."): é valor, não vai pro entregador.
    const obs = String(d.observacao || '').split(/\r?\n/)
      .filter(l => !/^\s*M[úu]ltiplo\s*:/i.test(l)).join('\n').trim();
    if (obs) {
      c.linha();
      c.texto(`Obs: ${obs}`);
    }
    return c.avancarECortar().bytes();
  }

  /** Cupom do balcão + via do entregador, em sequência (um envio só). */
  function montarCuponsPedido(d) {
    const balcao = montarCupomPedido(d);
    const entrega = montarCupomEntrega(d);
    const tudo = new Uint8Array(balcao.length + entrega.length);
    tudo.set(balcao, 0);
    tudo.set(entrega, balcao.length);
    return tudo;
  }

  /**
   * d: { empresa, aberto: bool, abertoPor, abertura, fechamento, fechadoPor,
   *      formaFechamento, trocoInicial, dinheiroRecebido, suprimentos, sangrias,
   *      movimentos:[{tipo, valor, motivo}], esperado, contado, diferenca, observacao }
   */
  function montarCupomFechamento(d) {
    const c = new Cupom();
    cabecalho(c, d.empresa);
    c.texto('FECHAMENTO DE CAIXA', { negrito: true, centro: true });
    if (d.aberto) c.texto('(CAIXA AINDA ABERTO - PARCIAL)', { centro: true });
    c.linha();
    c.texto(`Aberto por: ${d.abertoPor || '-'}`);
    c.texto(`Abertura:   ${d.abertura || ''}`);
    if (!d.aberto) {
      c.texto(`Fechamento: ${d.fechamento || ''}`);
      c.texto(`Fechado por: ${d.fechadoPor || '-'}${d.formaFechamento ? ` (${d.formaFechamento})` : ''}`);
    }
    c.linha();
    c.colunasLR('Troco inicial', moeda(d.trocoInicial));
    c.colunasLR('Dinheiro recebido', moeda(d.dinheiroRecebido));
    c.colunasLR('Suprimentos', '+' + moeda(d.suprimentos));
    for (const m of (d.movimentos || []).filter(m => m.tipo === 'suprimento')) {
      c.colunasLR(`  ${m.motivo || 'Suprimento'}`, '+' + moeda(m.valor));
    }
    c.colunasLR('Sangrias', '-' + moeda(d.sangrias));
    for (const m of (d.movimentos || []).filter(m => m.tipo === 'sangria')) {
      c.colunasLR(`  ${m.motivo || 'Sangria'}`, '-' + moeda(m.valor));
    }
    c.linha();
    c.colunasLR('Valor esperado', moeda(d.esperado), true);
    if (d.contado != null) {
      c.colunasLR('Valor contado', moeda(d.contado));
      c.colunasLR('DIFERENÇA', moedaSinal(d.diferenca), true);
    }
    if (d.observacao) {
      c.linha();
      c.texto(`Obs: ${d.observacao}`);
    }
    return c.avancarECortar().bytes();
  }

  // ------------------------------------------------------------------
  // Resumos do fechamento de caixa (4 comprovantes extras)
  // d (comum): { empresa, periodo:'Caixa de ... a ...', parcial: bool }
  // ------------------------------------------------------------------

  /** Texto do banco que veio escapado pra HTML ("&amp;") volta ao normal. */
  function textoPuro(s) {
    return String(s ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
  }

  function cabecalhoResumo(c, d, titulo, subtitulo) {
    cabecalho(c, d.empresa);
    c.texto(titulo, { negrito: true, centro: true });
    if (subtitulo) c.texto(subtitulo, { centro: true });
    if (d.periodo) c.texto(d.periodo, { centro: true });
    if (d.parcial) c.texto('(CAIXA AINDA ABERTO - PARCIAL)', { centro: true });
    c.linha();
  }

  /** d.pedidos: { criados, cancelados, entregues, entregaPendente, pagos,
   *  pagamentoPendente, finalizados, totalVendido, totalPendente } */
  function montarCupomResumoPedidos(d) {
    const p = d.pedidos || {};
    const c = new Cupom();
    cabecalhoResumo(c, d, 'RESUMO DOS PEDIDOS');
    c.colunasLR('Pedidos no período', String(p.criados || 0));
    c.colunasLR('  Cancelados', String(p.cancelados || 0));
    c.colunasLR('  Válidos', String((p.criados || 0) - (p.cancelados || 0)));
    c.linha();
    c.texto('ENTREGA', { negrito: true });
    c.colunasLR('  Entregues', String(p.entregues || 0));
    c.colunasLR('  A entregar', String(p.entregaPendente || 0));
    c.linha();
    c.texto('PAGAMENTO', { negrito: true });
    c.colunasLR('  Pagos', String(p.pagos || 0));
    c.colunasLR('  Aguardando pagamento', String(p.pagamentoPendente || 0));
    c.linha();
    c.colunasLR('FINALIZADOS (entregues e pagos)', String(p.finalizados || 0), true);
    c.linha();
    const vendido = Number(p.totalVendido || 0);
    const pendente = Number(p.totalPendente || 0);
    c.colunasLR('Total vendido', moeda(vendido), true);
    c.colunasLR('  Já pago', moeda(vendido - pendente));
    c.colunasLR('  A receber', moeda(pendente));
    return c.avancarECortar().bytes();
  }

  /** d.recebido / d.pendente: { dinheiro, pix, cartao_credito } */
  function montarCupomRecebimentos(d) {
    const rec = d.recebido || {};
    const pen = d.pendente || {};
    const FORMAS = [['Dinheiro', 'dinheiro'], ['Pix', 'pix'], ['Cartão', 'cartao_credito']];
    const c = new Cupom();
    cabecalhoResumo(c, d, 'RECEBIMENTOS POR FORMA');
    const trio = (nome, a, b, negrito) => c.colunasLR(nome.padEnd(10) + a.padStart(18), b.padStart(19), negrito);
    trio('', 'Recebido', 'Pendente');
    c.linha();
    let totRec = 0, totPen = 0;
    for (const [nome, k] of FORMAS) {
      totRec += Number(rec[k] || 0); totPen += Number(pen[k] || 0);
      trio(nome, moeda(rec[k]), moeda(pen[k]));
    }
    c.linha();
    c.colunasLR('TOTAL RECEBIDO', moeda(totRec), true);
    c.colunasLR('TOTAL PENDENTE', moeda(totPen), true);
    c.linha();
    c.texto('Recebido = confirmado pelo Caixa nesta sessão. Pendente = pedidos do período ainda não pagos, na forma escolhida no pedido.');
    return c.avancarECortar().bytes();
  }

  /** d.agua: [{ nome, anos:[{ ano, qtd }] }] (só garrafões cheios vendidos) */
  function montarCupomAguaVendida(d) {
    const c = new Cupom();
    cabecalhoResumo(c, d, 'ÁGUAS VENDIDAS', 'por tipo e ano de validade');
    const marcas = (d.agua || []).filter(m => (m.anos || []).some(a => a.qtd > 0));
    let total = 0;
    if (!marcas.length) c.texto('Nenhuma água vendida no período.');
    marcas.forEach((m, i) => {
      const sub = m.anos.reduce((s, a) => s + a.qtd, 0);
      total += sub;
      if (i) c.texto('');
      c.colunasLR(textoPuro(m.nome), String(sub), true);
      for (const a of [...m.anos].sort((x, y) => x.ano - y.ano)) c.colunasLR(`  Validade ${a.ano}`, String(a.qtd));
    });
    c.linha();
    c.colunasLR('TOTAL DE GARRAFÕES', String(total), true);
    return c.avancarECortar().bytes();
  }

  /** d.gas: [{ nome, qtd }] (botijões entregues no período) */
  function montarCupomGasVendido(d) {
    const c = new Cupom();
    cabecalhoResumo(c, d, 'GÁS VENDIDO', 'botijões entregues por marca');
    const marcas = (d.gas || []).filter(g => g.qtd > 0);
    if (!marcas.length) c.texto('Nenhum gás vendido no período.');
    for (const g of marcas) c.colunasLR(textoPuro(g.nome), String(g.qtd));
    c.linha();
    c.colunasLR('TOTAL DE BOTIJÕES', String(marcas.reduce((s, g) => s + g.qtd, 0)), true);
    return c.avancarECortar().bytes();
  }

  /** Os 4 resumos em sequência (um envio só). */
  function montarCuponsResumoCaixa(d) {
    const partes = [montarCupomResumoPedidos(d), montarCupomRecebimentos(d),
                    montarCupomAguaVendida(d), montarCupomGasVendido(d)];
    const tudo = new Uint8Array(partes.reduce((s, p) => s + p.length, 0));
    let pos = 0;
    for (const p of partes) { tudo.set(p, pos); pos += p.length; }
    return tudo;
  }

  const api = { Cupom, codificar, quebrar, moeda, moedaSinal, dataHora,
                montarCupomTeste, montarCupomPedido, montarCupomEntrega, montarCuponsPedido,
                montarCupomFechamento, montarCupomResumoPedidos, montarCupomRecebimentos,
                montarCupomAguaVendida, montarCupomGasVendido, montarCuponsResumoCaixa, COLUNAS };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window === 'undefined') return; // Node: só a parte pura

  // ==================================================================
  // Navegador: configuração por aparelho, envio ao agente e telas
  // ==================================================================
  const CHAVE_CFG = 'impressora_cfg';
  const CFG_PADRAO = {
    ativa: false,
    url: 'http://localhost:9101',
    autoPedido: false,
    autoFechamento: false,
    empresaNome: 'Depósito do Mago',
    empresaTelefone: '',
  };
  const URL_VALIDA = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

  // A impressora está ligada a UM computador, então a configuração fica no
  // navegador dele (não no banco compartilhado).
  function lerCfg() {
    try {
      return { ...CFG_PADRAO, ...JSON.parse(localStorage.getItem(CHAVE_CFG) || '{}') };
    } catch (_) {
      return { ...CFG_PADRAO };
    }
  }

  function gravarCfg(cfg) {
    try { localStorage.setItem(CHAVE_CFG, JSON.stringify(cfg)); return true; } catch (_) { return false; }
  }

  function empresaDaCfg(cfg) {
    return { nome: cfg.empresaNome || CFG_PADRAO.empresaNome, telefone: cfg.empresaTelefone || '' };
  }

  /** Entrega os bytes ao agente local. Nunca lança: devolve {ok, erro}. */
  async function enviar(bytes, urlAgente) {
    const alvo = urlAgente || lerCfg().url;
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      let resp;
      try {
        resp = await fetch(alvo + '/imprimir', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dados_b64: btoa(bin) }),
          signal: ctrl.signal,
        });
      } catch (_) {
        return { ok: false, erro: `Agente de impressão não encontrado em ${alvo}. Confira se ele está em execução neste computador.` };
      }
      let corpo = null;
      try { corpo = await resp.json(); } catch (_) { /* resposta sem JSON */ }
      if (!resp.ok || !corpo || !corpo.ok) return { ok: false, erro: (corpo && corpo.erro) || 'Falha ao imprimir.' };
      return { ok: true };
    } finally {
      clearTimeout(timer);
    }
  }

  async function enviarComAviso(bytes, urlAgente) {
    const r = await enviar(bytes, urlAgente);
    toast(r.ok ? 'Cupom enviado para a impressora.' : r.erro, !r.ok, r.ok ? 3000 : 7000);
    return r.ok;
  }

  /** Verdadeiro se a impressora está ativa neste aparelho; senão avisa e abre a configuração. */
  function exigirAtiva() {
    if (lerCfg().ativa) return true;
    toast('A impressora não está ativada neste aparelho. Ative em Configurar impressora.', true, 5000);
    abrirConfig();
    return false;
  }

  const emAndamento = new Set(); // trava contra duplo toque (cupom duplicado)

  function formatarEndereco(c) {
    if (!c) return '';
    const linha1 = [c.endereco_rua, c.endereco_numero].filter(Boolean).join(', ');
    const cidade = [c.endereco_cidade, c.endereco_estado].filter(Boolean).join('/');
    const partes = [linha1, c.endereco_complemento, c.endereco_bairro, cidade,
                    c.endereco_cep ? `CEP ${c.endereco_cep}` : ''].filter(Boolean);
    return partes.length ? partes.join(' - ') : (c.endereco || '');
  }

  const FORMA_LABEL = { dinheiro: 'Dinheiro', pix: 'Pix', cartao_credito: 'Cartão de crédito', misto: 'Misto', multiplo: 'Múltiplo' };
  const TIPO_VASILHAME_LABEL = { troca: 'Troca', venda: 'Venda do vasilhame', comodato: 'Comodato',
                                 vazio_avulso: 'Venda de vazio', vazio_gas_avulso: 'Venda de vazio gás' };

  function nomeItem(it) {
    if (it.tipo_vasilhame === 'vazio_avulso') return `Vasilhame ${it.tamanho_litros_vazio}L val. ${it.ano_validade_vazio}`;
    if (it.tipo_vasilhame === 'vazio_gas_avulso') return `Gás - vasilhame vazio${it.marcas ? ' ' + it.marcas.nome : ''}`;
    const m = it.marcas;
    const base = m ? (m.tipo === 'agua' && m.tamanho_litros ? `${m.nome} (${m.tamanho_litros}L)` : m.nome) : '-';
    return base + (it.lotes_garrafao ? ` val. ${it.lotes_garrafao.ano_validade}` : '');
  }

  /** Lê o pedido no Supabase (somente leitura) e monta o dicionário do cupom. */
  async function dadosPedido(id) {
    const { data: p, error } = await sb.from('pedidos')
      .select('*, clientes(nome, apelido, endereco, endereco_rua, endereco_numero, endereco_complemento, endereco_bairro, endereco_cidade, endereco_estado, endereco_cep), entregador:usuarios!pedidos_entregador_id_fkey(nome)')
      .eq('id', id).single();
    if (error || !p) throw error || new Error('pedido não encontrado');

    const { data: itens } = await sb.from('itens_pedido')
      .select('*, marcas(nome, tipo, tamanho_litros), lotes_garrafao(ano_validade)').eq('pedido_id', id);
    const ids = (itens || []).map(it => it.id);
    const { data: splits } = ids.length
      ? await sb.from('vazios_devolvidos_pedido').select('*').in('item_pedido_id', ids)
      : { data: [] };
    const { data: pagamentos } = await sb.from('pagamentos_pedido').select('forma, valor').eq('pedido_id', id);

    const totalPago = Math.round(((pagamentos || []).reduce((s, x) => s + parseFloat(x.valor), 0) + Number.EPSILON) * 100) / 100;
    const total = parseFloat(p.total);
    let situacao = 'PAGAMENTO PENDENTE';
    if (totalPago >= total && total > 0) situacao = 'PAGAMENTO CONFIRMADO';
    else if (totalPago > 0) situacao = `PAGO ${moeda(totalPago)} - FALTA ${moeda(total - totalPago)}`;
    if (p.status_entrega === 'entregue') situacao += ' / ENTREGUE';

    const cli = p.clientes || {};
    return {
      status: p.status,
      numero: p.numero,
      data: dataHora(p.data),
      cliente: { nome: cli.nome || '', endereco: formatarEndereco(cli) },
      entregador: p.entregador ? p.entregador.nome : '',
      entrega: {
        situacao: p.status_entrega === 'entregue' ? 'ENTREGUE' : 'PENDENTE',
        dataEntrega: p.status_entrega === 'entregue' ? dataHora(p.data_entrega) : '',
      },
      itens: (itens || []).map(it => {
        const detalhes = [];
        const devolvidos = (splits || []).filter(s => s.item_pedido_id === it.id);
        if (devolvidos.length) detalhes.push('Vazio devolvido: ' + devolvidos.map(s => `${s.quantidade}x val. ${s.ano_validade}`).join(', '));
        return { nome: nomeItem(it), qtd: it.quantidade, preco: parseFloat(it.preco_unitario) + parseFloat(it.preco_vasilhame || 0), tipo: TIPO_VASILHAME_LABEL[it.tipo_vasilhame] || it.tipo_vasilhame || '', detalhes };
      }),
      total,
      pagamento: FORMA_LABEL[p.forma_pagamento] || p.forma_pagamento,
      situacao,
      observacao: p.observacao || '',
    };
  }

  async function imprimirPedido(id) {
    if (!exigirAtiva()) return;
    if (emAndamento.has('pedido:' + id)) return;
    emAndamento.add('pedido:' + id);
    try {
      let d;
      try { d = await dadosPedido(id); } catch (e) { toastErro('carregar o pedido para imprimir', e); return; }
      if (d.status === 'cancelado') { toast('Pedido cancelado: não há cupom para imprimir.', true); return; }
      d.empresa = empresaDaCfg(lerCfg());
      await enviarComAviso(montarCuponsPedido(d)); // balcão + via do entregador, no mesmo envio
    } finally {
      emAndamento.delete('pedido:' + id);
    }
  }

  async function imprimirFechamentoCaixa(sessaoId) {
    if (!exigirAtiva()) return;
    if (emAndamento.has('caixa:' + sessaoId)) return;
    emAndamento.add('caixa:' + sessaoId);
    try {
      const r = await buscarDadosSessaoCaixa(sessaoId);
      if (r.error) { toastErro('carregar o caixa para imprimir', r.error); return; }
      const s = r.sessao;
      await enviarComAviso(montarCupomFechamento({
        empresa: empresaDaCfg(lerCfg()),
        aberto: s.status === 'aberto',
        abertoPor: s.aberto_por_usuario?.nome,
        abertura: dataHora(s.aberto_em),
        fechamento: dataHora(s.fechado_em),
        fechadoPor: s.fechado_por_usuario?.nome || (s.forma_fechamento === 'automatico' ? 'Sistema' : ''),
        formaFechamento: s.forma_fechamento === 'automatico' ? 'automático' : (s.forma_fechamento === 'manual' ? 'manual' : ''),
        trocoInicial: parseFloat(s.troco_inicial),
        dinheiroRecebido: r.dinheiroRecebido,
        suprimentos: r.suprimentos,
        sangrias: r.sangrias,
        movimentos: (r.movimentos || []).map(m => ({ tipo: m.tipo, valor: parseFloat(m.valor), motivo: m.motivo })),
        esperado: r.esperado,
        contado: s.valor_contado != null ? parseFloat(s.valor_contado) : null,
        diferenca: s.diferenca != null ? parseFloat(s.diferenca) : null,
        observacao: s.observacao_fechamento || '',
      }));
    } finally {
      emAndamento.delete('caixa:' + sessaoId);
    }
  }

  /** Os 4 resumos do caixa (pedidos, recebimentos, águas, gás) num envio só. */
  async function imprimirResumosCaixa(sessaoId) {
    if (!exigirAtiva()) return;
    if (emAndamento.has('resumos:' + sessaoId)) return;
    emAndamento.add('resumos:' + sessaoId);
    try {
      const r = await buscarDadosSessaoCaixa(sessaoId);
      if (r.error) { toastErro('carregar o caixa para imprimir', r.error); return; }
      const s = r.sessao;
      const aberto = s.status === 'aberto';
      const fim = aberto || !s.fechado_em ? new Date().toISOString() : s.fechado_em;
      const resumo = await calcularResumoPeriodoCaixa(s.aberto_em, fim, s.id);
      const pr = resumo.pedidosResumo;
      const porMarca = resumo.estoqueResumo.vendidosPorMarca.porMarca || {};
      await enviarComAviso(montarCuponsResumoCaixa({
        empresa: empresaDaCfg(lerCfg()),
        periodo: `Caixa de ${dataHora(s.aberto_em)} a ${dataHora(fim)}`,
        parcial: aberto,
        pedidos: pr,
        recebido: pr.recebidoPorForma,
        pendente: pr.pendentePorForma,
        agua: Object.values(porMarca).map(m => ({
          nome: m.label,
          anos: Object.entries(m.porAno).map(([ano, qtd]) => ({ ano: Number(ano), qtd })),
        })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
        gas: Object.entries(resumo.gasVendido || {}).map(([nome, qtd]) => ({ nome, qtd }))
          .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
      }));
    } finally {
      emAndamento.delete('resumos:' + sessaoId);
    }
  }

  // Impressão automática (opcional, por aparelho). Não bloqueia nem
  // interrompe o fluxo: falha de impressão só mostra aviso.
  function aposCriarPedido(id) {
    const cfg = lerCfg();
    if (cfg.ativa && cfg.autoPedido) imprimirPedido(id);
  }

  function aposFecharCaixa(sessaoId) {
    const cfg = lerCfg();
    if (cfg.ativa && cfg.autoFechamento) {
      // o cupom do caixa primeiro; os 4 resumos logo depois (falha em um não impede o outro)
      imprimirFechamentoCaixa(sessaoId).catch(() => {}).then(() => imprimirResumosCaixa(sessaoId)).catch(() => {});
    }
  }

  // ---------------- Tela de configuração ----------------
  function garantirModal() {
    if (document.getElementById('modal-impressora')) return;
    const el = document.createElement('div');
    el.className = 'modal-overlay';
    el.id = 'modal-impressora';
    el.innerHTML = `
      <div class="modal">
        <div class="modal-title">Impressora térmica</div>
        <div class="card-sub" style="margin-bottom:14px">Vale só para este computador. O agente de impressão precisa estar em execução nele.</div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="imp-ativa"> Usar impressora neste aparelho</label>
        </div>
        <div class="form-group">
          <label class="form-label">Endereço do agente</label>
          <input class="form-control" id="imp-url" placeholder="http://localhost:9101" autocomplete="off">
        </div>
        <div class="form-group">
          <label class="form-label">Nome no cabeçalho do cupom</label>
          <input class="form-control" id="imp-nome" maxlength="40" autocomplete="off">
        </div>
        <div class="form-group">
          <label class="form-label">Telefone no cabeçalho (opcional)</label>
          <input class="form-control" id="imp-telefone" maxlength="30" autocomplete="off">
        </div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="imp-auto-pedido"> Imprimir o pedido ao criá-lo</label>
        </div>
        <div class="form-group">
          <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="imp-auto-fechamento"> Imprimir o fechamento ao fechar o caixa (com os 4 resumos)</label>
        </div>
        <div class="form-group" style="padding:10px 12px;border:1px solid var(--border);border-radius:10px">
          <div id="imp-status" class="card-sub" style="margin-bottom:8px">Verificando...</div>
          <button class="btn btn-success btn-sm btn-block" id="imp-btn-ligar" onclick="Impressora.reiniciarAgente()">Reiniciar impressora</button>
        </div>
        <button class="btn btn-primary btn-sm btn-block" onclick="Impressora.salvarConfig()">Salvar</button>
        <button class="btn btn-outline btn-sm btn-block" style="margin-top:8px" onclick="Impressora.imprimirTeste()">Imprimir cupom de teste</button>
        <button class="btn btn-outline btn-sm btn-block" style="margin-top:8px" onclick="closeModal('modal-impressora')">Fechar</button>
      </div>`;
    document.body.appendChild(el);
  }

  function abrirConfig() {
    garantirModal();
    const cfg = lerCfg();
    document.getElementById('imp-ativa').checked = cfg.ativa;
    document.getElementById('imp-url').value = cfg.url;
    document.getElementById('imp-nome').value = cfg.empresaNome;
    document.getElementById('imp-telefone').value = cfg.empresaTelefone;
    document.getElementById('imp-auto-pedido').checked = cfg.autoPedido;
    document.getElementById('imp-auto-fechamento').checked = cfg.autoFechamento;
    openModal('modal-impressora');
    atualizarStatusAgente();
  }

  // ---------------- Ligar / desligar o agente local ----------------
  // O navegador não abre programas sozinho: o botão chama o endereço
  // depositoimpressora:// (registrado uma vez no Windows por
  // impressora/registrar-botao.py), que abre o ligar.pyw.
  function urlAgenteDaTela() {
    const el = document.getElementById('imp-url');
    return ((el && el.value.trim()) || lerCfg().url || 'http://localhost:9101').replace(/\/+$/, '');
  }

  async function agenteLigado() {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1500);
      const r = await fetch(urlAgenteDaTela() + '/status', { signal: ctrl.signal });
      clearTimeout(t);
      return r.ok;
    } catch (_) { return false; }
  }

  function mostrarStatusAgente(ligado, texto) {
    const el = document.getElementById('imp-status');
    if (!el) return;
    el.innerHTML = `<span style="font-weight:700;color:${ligado ? 'var(--green)' : 'var(--red)'}">● ${ligado ? 'Impressora ligada' : 'Impressora desligada'}</span>${texto ? `<div style="margin-top:4px">${texto}</div>` : ''}`;
    const l = document.getElementById('imp-btn-ligar');
    if (l) l.disabled = false;
  }

  async function atualizarStatusAgente() {
    const ligado = await agenteLigado();
    mostrarStatusAgente(ligado, ligado ? '' : 'Clique em <b>Reiniciar impressora</b> para ligar.');
  }

  // O "vigia" (impressora/vigia.pyw) fica sempre ligado no computador, uma porta acima
  // do agente. Ele liga/reinicia o agente; o botão só conversa com ele pela rede,
  // sem abrir programa pelo navegador.
  function urlVigiaDaTela() {
    const u = new URL(urlAgenteDaTela());
    u.port = String(Number(u.port || 80) + 1);
    return u.origin;
  }

  async function chamarVigia(caminho, metodo) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetch(urlVigiaDaTela() + caminho, { method: metodo || 'POST', signal: ctrl.signal });
      return r.ok ? await r.json() : null;
    } catch (_) { return null; } finally { clearTimeout(t); }
  }

  const TEXTO_SEM_VIGIA = 'O programa que cuida da impressora não está ativo neste computador. Dê um duplo clique em <b>iniciar-impressora.bat</b>, na pasta do sistema (uma vez por computador: <b>python impressora\\registrar-botao.py inicio</b> para ele ligar sozinho com o Windows).';

  async function reiniciarAgente() {
    const b = document.getElementById('imp-btn-ligar'); if (b) b.disabled = true;
    mostrarStatusAgente(false, 'Reiniciando a impressora...');
    const r = await chamarVigia('/reiniciar');
    if (!r) { mostrarStatusAgente(await agenteLigado(), TEXTO_SEM_VIGIA); return; }
    const ligado = await agenteLigado();
    mostrarStatusAgente(ligado, ligado ? '' : 'O agente não subiu. Veja o arquivo impressora/agente.log.');
    if (ligado) toast('Impressora reiniciada!');
  }

  async function ligarAgente() { return reiniciarAgente(); }

  /** Lê o formulário; devolve a configuração ou null (com aviso) se for inválida. */
  function lerFormulario() {
    const url = document.getElementById('imp-url').value.trim().replace(/\/+$/, '');
    // O agente só pode estar neste computador (loopback): o cupom nunca sai da máquina.
    if (!URL_VALIDA.test(url)) {
      toast('Endereço inválido. Use algo como http://localhost:9101', true, 5000);
      return null;
    }
    return {
      ativa: document.getElementById('imp-ativa').checked,
      url,
      empresaNome: document.getElementById('imp-nome').value.trim() || CFG_PADRAO.empresaNome,
      empresaTelefone: document.getElementById('imp-telefone').value.trim(),
      autoPedido: document.getElementById('imp-auto-pedido').checked,
      autoFechamento: document.getElementById('imp-auto-fechamento').checked,
    };
  }

  function salvarConfig() {
    const cfg = lerFormulario();
    if (!cfg) return;
    if (!gravarCfg(cfg)) { toast('Não foi possível salvar neste navegador.', true); return; }
    toast('Configuração da impressora salva!');
    closeModal('modal-impressora');
  }

  // Testa com o que está na tela, sem exigir salvar antes (e sem gravar nada).
  async function imprimirTeste() {
    const cfg = lerFormulario();
    if (!cfg) return;
    await enviarComAviso(montarCupomTeste({ nome: cfg.empresaNome, telefone: cfg.empresaTelefone }), cfg.url);
  }

  global.Impressora = { ...api, imprimirPedido, imprimirFechamentoCaixa, imprimirResumosCaixa, aposCriarPedido, aposFecharCaixa,
                        abrirConfig, salvarConfig, imprimirTeste, lerCfg, enviar, ligarAgente, reiniciarAgente };
})(typeof window !== 'undefined' ? window : globalThis);

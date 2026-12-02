// Testes da parte pura de impressora.js (montagem dos cupons ESC/POS).
// Rodar (na raiz do projeto):  node --test impressora/cupons.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../impressora.js');

const comoTexto = (bytes) => Buffer.from(bytes).toString('latin1');

const pedido = {
  empresa: { nome: 'Depósito do Mago', telefone: '(11) 99999-0000' },
  numero: 42,
  data: '01/12/2026 20:10',
  cliente: { nome: 'João Açaí', endereco: 'Rua A, 10 - Centro' },
  entregador: 'Carlos',
  itens: [{ qtd: 2, nome: 'Água 20L Indaiá', preco: 12.5, detalhes: ['Troca de vasilhame'] }],
  total: 25,
  pagamento: 'Pix',
  situacao: 'PAGO',
  observacao: 'Múltiplo: Dinheiro R$ 10,00 + Pix R$ 15,00\nPortão azul',
  entrega: { situacao: 'PENDENTE', dataEntrega: '' },
};

test('acentos do português saem em cp850 (a térmica usa essa tabela)', () => {
  assert.equal(Buffer.from(I.codificar('çãé')).toString('hex'), '87c682');
});

test('moeda no padrão brasileiro, com sinal quando negativa', () => {
  assert.equal(I.moeda(1234.5), 'R$ 1.234,50');
  assert.equal(I.moedaSinal(-3), '-R$ 3,00');
});

test('texto longo quebra sem passar da largura pedida', () => {
  const linhas = I.quebrar('Rua das Palmeiras muito comprida numero 123 bairro Centro cidade Teste', 20);
  assert.ok(linhas.length > 1);
  for (const l of linhas) assert.ok(l.length <= 20, `linha longa: "${l}"`);
});

test('cupom do balcão não imprime telefone do cliente e mostra o total', () => {
  const t = comoTexto(I.montarCupomPedido(pedido));
  assert.ok(!t.includes('Tel:'));
  assert.ok(t.includes('TOTAL'));
});

test('via do entregador não mostra preço, total, "R$" nem a linha de pagamento múltiplo', () => {
  const t = comoTexto(I.montarCupomEntrega(pedido));
  assert.ok(t.includes('VIA DO ENTREGADOR'));
  assert.ok(!t.includes('TOTAL'));
  assert.ok(!t.includes('R$'));
  assert.ok(!/M.ltiplo/.test(t), 'a linha "Múltiplo: ..." tem valores e não pode ir ao entregador');
  assert.ok(/Port.o azul/.test(t), 'a observação útil ao entregador deve ficar');
});

test('pedido imprime balcão + via do entregador em um envio só, com 2 cortes', () => {
  const bytes = I.montarCuponsPedido(pedido);
  assert.equal(bytes.length, I.montarCupomPedido(pedido).length + I.montarCupomEntrega(pedido).length);
  assert.equal((comoTexto(bytes).match(/\x1dV/g) || []).length, 2);
});

test('fechamento de caixa traz esperado, contado e diferença', () => {
  const t = comoTexto(I.montarCupomFechamento({
    empresa: pedido.empresa, abertoPor: 'Ana', abertura: '01/12/2026 08:00',
    fechamento: '01/12/2026 18:00', fechadoPor: 'Ana', trocoInicial: 100,
    dinheiroRecebido: 500, suprimentos: 0, sangrias: 50, movimentos: [],
    esperado: 550, contado: 548, diferenca: -2,
  }));
  assert.ok(t.includes('FECHAMENTO DE CAIXA'));
  assert.ok(t.includes('R$ 550,00'));
  assert.ok(t.includes('R$ 548,00'));
  assert.ok(t.includes('-R$ 2,00'));
});

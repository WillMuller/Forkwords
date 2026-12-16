// Testes da API do Forkwords — rodam com o test runner do próprio Node.
// Para rodar: npm test
// Os testes sobem o servidor numa porta de teste, com um arquivo de dados
// temporário, e apagam tudo no final.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PORT = 3101;
const BASE = `http://localhost:${PORT}`;
const TEST_DATA = path.join(__dirname, 'data.test.json');

let server;
let ownerToken = '';
let sellerToken = '';
let productA = null;
let productB = null;
let saleId = null;
let boletoFinanceId = null;

function auth(token) {
  return { 'Content-Type': 'application/json', 'x-session-token': token };
}

async function req(method, route, body, token) {
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: auth(token || ownerToken),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function post(route, body, token) {
  return req('POST', route, body, token);
}

before(async () => {
  if (fs.existsSync(TEST_DATA)) fs.unlinkSync(TEST_DATA);
  server = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), DATA_FILE: TEST_DATA },
  });
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${BASE}/api/setup-needed`);
      if (res.ok) return;
    } catch {
      // ainda subindo
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('O servidor de teste não subiu.');
});

after(() => {
  server.kill();
  if (fs.existsSync(TEST_DATA)) fs.unlinkSync(TEST_DATA);
});

test('precisa de setup no início e cria a conta do dono', async () => {
  const setup = await (await fetch(`${BASE}/api/setup-needed`)).json();
  assert.strictEqual(setup.needed, true);

  const { status, data } = await post('/api/users/setup', { name: 'Dono Teste', pin: '1234' });
  assert.strictEqual(status, 201);
  assert.strictEqual(data.user.role, 'dono');
  ownerToken = data.token;
  assert.ok(ownerToken.length > 10);
});

test('sem token, a API devolve 401', async () => {
  const res = await fetch(`${BASE}/api/products`);
  assert.strictEqual(res.status, 401);
});

test('cadastra fornecedor e cliente', async () => {
  const sup = await post('/api/suppliers', { name: 'Distribuidora Teste', phone: '48999990000' });
  assert.strictEqual(sup.status, 201);
  assert.strictEqual(sup.data.id, 1);

  const cust = await post('/api/customers', { name: 'Cliente Teste', phone: '48988880000' });
  assert.strictEqual(cust.status, 201);
  assert.strictEqual(cust.data.id, 1);
});

test('cadastra produto com margem calculada e busca por código de barras', async () => {
  const { status, data } = await post('/api/products', {
    name: 'Camiseta Teste',
    sku: '7891234567890',
    category: 'Vestuário',
    cost: 10,
    price: 25,
    wholesalePrice: 15,
    wholesaleMinQty: 10,
    supplierId: 1,
    stock: 20,
    minStock: 5,
  });
  assert.strictEqual(status, 201);
  assert.strictEqual(data.margin, 60);
  productA = data;

  const found = await req('GET', '/api/products/barcode/7891234567890');
  assert.strictEqual(found.status, 200);
  assert.strictEqual(found.data.name, 'Camiseta Teste');

  const missing = await req('GET', '/api/products/barcode/0000000');
  assert.strictEqual(missing.status, 404);
});

test('vendedor não pode criar produto, mas pode vender', async () => {
  const created = await post('/api/users', { name: 'Vendedora', pin: '5678', role: 'vendedor' });
  assert.strictEqual(created.status, 201);

  const login = await post('/api/auth/login', { name: 'Vendedora', pin: '5678' });
  assert.strictEqual(login.status, 200);
  sellerToken = login.data.token;

  const denied = await post('/api/products', { name: 'Não pode', cost: 1, price: 2, stock: 1 }, sellerToken);
  assert.strictEqual(denied.status, 403);
});

test('registra venda no varejo e baixa o estoque', async () => {
  const { status, data } = await post('/api/sales', {
    items: [{ productId: productA.id, quantity: 2 }],
    mode: 'varejo',
    payment: 'pix',
    customerId: 1,
  }, sellerToken);
  assert.strictEqual(status, 201);
  assert.strictEqual(data.total, 50);
  assert.strictEqual(data.payment, 'pix');
  saleId = data.id;

  const products = await (await fetch(`${BASE}/api/products`, { headers: auth(ownerToken) })).json();
  assert.strictEqual(products[0].stock, 18);

  const movements = await (await fetch(`${BASE}/api/stock/movements`, { headers: auth(ownerToken) })).json();
  assert.strictEqual(movements[0].type, 'saida');
  assert.strictEqual(movements[0].quantity, 2);
});

test('venda no atacado usa o preço de atacado', async () => {
  const { status, data } = await post('/api/sales', {
    items: [{ productId: productA.id, quantity: 10 }],
    mode: 'atacado',
    payment: 'dinheiro',
  }, sellerToken);
  assert.strictEqual(status, 201);
  assert.strictEqual(data.total, 150); // 10 x R$ 15,00 (atacado)

  const products = await (await fetch(`${BASE}/api/products`, { headers: auth(ownerToken) })).json();
  assert.strictEqual(products[0].stock, 8);
});

test('rejeita venda com estoque insuficiente e produto inexistente', async () => {
  const tooMuch = await post('/api/sales', {
    items: [{ productId: productA.id, quantity: 100 }],
    payment: 'pix',
  });
  assert.strictEqual(tooMuch.status, 400);

  const ghost = await post('/api/sales', {
    items: [{ productId: 999, quantity: 1 }],
    payment: 'pix',
  });
  assert.strictEqual(ghost.status, 400);
});

test('combo com preço fechado é aplicado na venda', async () => {
  const b = await post('/api/products', {
    name: 'Caneca Teste', sku: '7890002', category: 'Papelaria',
    cost: 12, price: 30, stock: 10, minStock: 2,
  });
  assert.strictEqual(b.status, 201);
  productB = b.data;

  const combo = await post('/api/promotions', {
    type: 'combo',
    productIds: [productA.id, productB.id],
    fixedPrice: 25,
  });
  assert.strictEqual(combo.status, 201);

  // 1 camiseta (R$ 25) + 1 caneca (R$ 30) = R$ 55; combo fecha em R$ 25
  const { status, data } = await post('/api/sales', {
    items: [
      { productId: productA.id, quantity: 1 },
      { productId: productB.id, quantity: 1 },
    ],
    payment: 'cartao',
  });
  assert.strictEqual(status, 201);
  assert.strictEqual(data.total, 25);
  assert.strictEqual(data.appliedPromotions.length, 1);
  assert.strictEqual(data.appliedPromotions[0].value, 30);
});

test('cancela a venda e devolve o estoque', async () => {
  const before = await (await fetch(`${BASE}/api/products`, { headers: auth(ownerToken) })).json();
  const stockBefore = before.find((p) => p.id === productA.id).stock;

  const res = await post(`/api/sales/${saleId}/cancel`, {});
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.cancelled, true);

  const afterProducts = await (await fetch(`${BASE}/api/products`, { headers: auth(ownerToken) })).json();
  assert.strictEqual(afterProducts.find((p) => p.id === productA.id).stock, stockBefore + 2);

  const again = await post(`/api/sales/${saleId}/cancel`, {});
  assert.strictEqual(again.status, 400); // já cancelada
});

test('venda no boleto cria uma conta a receber', async () => {
  const { status, data } = await post('/api/sales', {
    items: [{ productId: productB.id, quantity: 1 }],
    payment: 'boleto',
    customerId: 1,
  });
  assert.strictEqual(status, 201);
  assert.strictEqual(data.total, 30);
  assert.ok(data.financeId);

  const bill = await (await fetch(`${BASE}/api/finance/${data.financeId}`, { headers: auth(ownerToken) })).json();
  assert.strictEqual(bill.type, 'receber');
  assert.strictEqual(bill.amount, 30);
  assert.strictEqual(bill.status, 'pendente');
  boletoFinanceId = bill.id;

  // Link de cobrança no WhatsApp
  const wa = await req('GET', `/api/whatsapp/finance/${boletoFinanceId}`);
  assert.strictEqual(wa.status, 200);
  assert.ok(wa.data.url.startsWith('https://wa.me/48988880000'));
});

test('parcelamento divide o valor em partes iguais com vencimentos mensais', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const { status, data } = await post('/api/finance', {
    type: 'pagar',
    description: 'Compra parcelada',
    amount: 1000.01,
    dueDate: today,
    installments: 3,
  });
  assert.strictEqual(status, 201);
  assert.strictEqual(data.length, 3);
  // 100001 centavos / 3 = 33334 + 33334 + 33333
  assert.deepStrictEqual(data.map((b) => b.amount), [333.34, 333.34, 333.33]);
  assert.deepStrictEqual(data.map((b) => b.installmentLabel), ['Parcela 1/3', 'Parcela 2/3', 'Parcela 3/3']);
  assert.strictEqual(data[0].installmentGroup, data[2].installmentGroup);
  assert.strictEqual(data[0].dueDate, today);
  const nextMonth = new Date(today + 'T12:00:00');
  nextMonth.setMonth(nextMonth.getMonth() + 1);
  assert.strictEqual(data[1].dueDate, nextMonth.toISOString().slice(0, 10));
});

test('conta recorrente gera a conta do mês seguinte ao dar baixa', async () => {
  const { data } = await post('/api/finance', {
    type: 'pagar',
    description: 'Aluguel',
    amount: 1200,
    dueDate: '2026-12-10',
    recurring: true,
  });
  assert.strictEqual(data.status, 'pendente');

  const settled = await post(`/api/finance/${data.id}/settle`, {});
  assert.strictEqual(settled.status, 200);
  assert.strictEqual(settled.data.bill.status, 'pago');
  assert.ok(settled.data.nextBill);
  assert.strictEqual(settled.data.nextBill.dueDate, '2027-01-10');
  assert.strictEqual(settled.data.nextBill.amount, 1200);
  assert.strictEqual(settled.data.nextBill.status, 'pendente');
});

test('anexo de boleto fica registrado na conta', async () => {
  const { status, data } = await post(`/api/finance/${boletoFinanceId}/attachments`, {
    name: 'boleto.pdf',
    kind: 'boleto',
    size: 102400,
  });
  assert.strictEqual(status, 201);
  assert.strictEqual(data.name, 'boleto.pdf');

  const bill = await (await fetch(`${BASE}/api/finance/${boletoFinanceId}`, { headers: auth(ownerToken) })).json();
  assert.strictEqual(bill.attachments.length, 1);
});

test('relatório traz vendas, lucro, giro e curva ABC', async () => {
  const report = await (await fetch(`${BASE}/api/reports/sales?days=30`, { headers: auth(ownerToken) })).json();
  assert.strictEqual(report.days, 30);
  assert.ok(report.total > 0);
  assert.ok(report.profit > 0);
  assert.strictEqual(report.daily.length, 30);
  assert.ok(Array.isArray(report.mostProfitable));
  assert.ok(Array.isArray(report.abc));
  assert.ok(report.abc.every((p) => ['A', 'B', 'C'].includes(p.class)));
});

test('exportação CSV do relatório vem com cabeçalho e linhas', async () => {
  const res = await fetch(`${BASE}/api/reports/sales.csv?days=7`, { headers: auth(ownerToken) });
  assert.strictEqual(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('dia;vendas;valor_total'));
  assert.ok(text.includes('produto;quantidade;faturamento;lucro'));
});

test('alertas e previsão devolvem a estrutura esperada', async () => {
  const alerts = await (await fetch(`${BASE}/api/alerts`, { headers: auth(ownerToken) })).json();
  for (const key of ['slow', 'expiring', 'runningOut', 'lowStock', 'billsDue', 'purchaseSuggestion']) {
    assert.ok(Array.isArray(alerts[key]), `alerts.${key} precisa ser uma lista`);
  }

  const forecast = await (await fetch(`${BASE}/api/forecast`, { headers: auth(ownerToken) })).json();
  assert.ok(Array.isArray(forecast.items));
  assert.ok(Array.isArray(forecast.orderBySupplier));
  const item = forecast.items.find((i) => i.productId === productA.id);
  assert.ok(item);
  assert.ok(item.demand7 >= 0);
  assert.ok(['subindo', 'estável', 'caindo'].includes(item.trend));
  assert.ok(['alta', 'média', 'baixa'].includes(item.confidence));
});

test('resumo do painel traz os KPIs', async () => {
  const summary = await (await fetch(`${BASE}/api/summary`, { headers: auth(ownerToken) })).json();
  assert.ok(summary.monthRevenue > 0);
  assert.ok(summary.stockValue >= 0);
  assert.ok(Array.isArray(summary.lowStock));
  assert.ok(Array.isArray(summary.daily));
  assert.strictEqual(summary.daily.length, 30);
  assert.ok(typeof summary.projectedBalance === 'number');
});

test('WhatsApp de pedido e de fornecedor montam o link wa.me', async () => {
  const sale = await (await fetch(`${BASE}/api/sales`, { headers: auth(ownerToken) })).json();
  const boletoSale = sale.find((s) => s.financeId === boletoFinanceId);
  const wa = await req('GET', `/api/whatsapp/sale/${boletoSale.id}/chegou`);
  assert.strictEqual(wa.status, 200);
  assert.ok(wa.data.url.startsWith('https://wa.me/48988880000'));
  assert.ok(wa.data.message.includes('pedido chegou'));

  const waSup = await req('GET', `/api/whatsapp/supplier/1?productId=${productA.id}&quantity=10`);
  assert.strictEqual(waSup.status, 200);
  assert.ok(waSup.data.url.startsWith('https://wa.me/48999990000'));
});

let commissionSellerId = null;
let commissionSaleId = null;

test('vendedor com comissão: venda grava a taxa e o valor da comissão', async () => {
  const created = await post('/api/users', { name: 'Comissionada', pin: '9999', role: 'vendedor', commissionRate: 10 });
  assert.strictEqual(created.status, 201);
  assert.strictEqual(created.data.commissionRate, 10);
  commissionSellerId = created.data.id;

  const invalid = await post('/api/users', { name: 'Taxa Errada', pin: '9999', role: 'vendedor', commissionRate: 150 });
  assert.strictEqual(invalid.status, 400);

  const login = await post('/api/auth/login', { name: 'Comissionada', pin: '9999' });
  assert.strictEqual(login.status, 200);
  const token = login.data.token;

  // 2 canecas de R$ 30 = R$ 60; comissão de 10% = R$ 6,00
  const sale = await post('/api/sales', {
    items: [{ productId: productB.id, quantity: 2 }],
    payment: 'pix',
  }, token);
  assert.strictEqual(sale.status, 201);
  assert.strictEqual(sale.data.total, 60);
  assert.strictEqual(sale.data.sellerName, 'Comissionada');
  assert.strictEqual(sale.data.commissionRate, 10);
  assert.strictEqual(sale.data.commission, 6);
  commissionSaleId = sale.data.id;
});

test('mudar a taxa vale só para as próximas vendas', async () => {
  const updated = await req('PUT', `/api/users/${commissionSellerId}/commission`, { commissionRate: 20 });
  assert.strictEqual(updated.status, 200);
  assert.strictEqual(updated.data.commissionRate, 20);

  const invalid = await req('PUT', `/api/users/${commissionSellerId}/commission`, { commissionRate: -5 });
  assert.strictEqual(invalid.status, 400);

  const login = await post('/api/auth/login', { name: 'Comissionada', pin: '9999' });
  const sale = await post('/api/sales', {
    items: [{ productId: productB.id, quantity: 1 }],
    payment: 'pix',
  }, login.data.token);
  assert.strictEqual(sale.status, 201);
  assert.strictEqual(sale.data.commission, 6); // 20% de R$ 30

  // Relatório: 2 vendas, R$ 90 de faturamento, R$ 6 + R$ 6 de comissão
  const report = await req('GET', '/api/reports/commissions?days=30');
  assert.strictEqual(report.status, 200);
  const row = report.data.sellers.find((s) => s.sellerId === commissionSellerId);
  assert.ok(row);
  assert.strictEqual(row.salesCount, 2);
  assert.strictEqual(row.revenue, 90);
  assert.strictEqual(row.commission, 12);
  assert.strictEqual(row.avgTicket, 45);
  assert.ok(report.data.totalCommission >= 12);

  // Cancelar a segunda venda tira a comissão dela do relatório
  const cancelled = await post(`/api/sales/${sale.data.id}/cancel`, {});
  assert.strictEqual(cancelled.status, 200);
  const after = await req('GET', '/api/reports/commissions?days=30');
  const rowAfter = after.data.sellers.find((s) => s.sellerId === commissionSellerId);
  assert.strictEqual(rowAfter.salesCount, 1);
  assert.strictEqual(rowAfter.commission, 6);
});

test('vendedor vê só a própria comissão e estoquista não acessa', async () => {
  const login = await post('/api/auth/login', { name: 'Comissionada', pin: '9999' });
  const own = await req('GET', '/api/reports/commissions?days=30', null, login.data.token);
  assert.strictEqual(own.status, 200);
  assert.strictEqual(own.data.sellers.length, 1);
  assert.strictEqual(own.data.sellers[0].sellerId, commissionSellerId);
  assert.strictEqual(own.data.totalCommission, 6);

  const stockUser = await post('/api/users', { name: 'Estoquista Teste', pin: '1111', role: 'estoquista' });
  assert.strictEqual(stockUser.status, 201);
  assert.strictEqual(stockUser.data.commissionRate, 0);
  const stockLogin = await post('/api/auth/login', { name: 'Estoquista Teste', pin: '1111' });
  const denied = await req('GET', '/api/reports/commissions?days=30', null, stockLogin.data.token);
  assert.strictEqual(denied.status, 403);

  const summary = await req('GET', '/api/summary');
  assert.ok(summary.data.monthCommission >= 6);
});

test('health check responde sem login e sem expor dados', async () => {
  const res = await fetch(`${BASE}/api/health`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { status: 'ok', service: 'forkwords' });
});

test('lista de reposição sugere quantidade e custo estimado', async () => {
  const created = await post('/api/products', {
    name: 'Produto Reposição', category: 'Teste', cost: 10, price: 20, stock: 2, minStock: 5,
  });
  assert.strictEqual(created.status, 201);
  const reorder = await req('GET', '/api/stock/reorder');
  assert.strictEqual(reorder.status, 200);
  const item = reorder.data.items.find((i) => i.id === created.data.id);
  assert.ok(item);
  assert.strictEqual(item.suggestedQuantity, 8);
  assert.strictEqual(item.estimatedCost, 80);
  assert.ok(reorder.data.totalEstimatedCost >= 80);
});

test('rejeita produto com estoque mínimo negativo ou validade inválida', async () => {
  const badMin = await post('/api/products', {
    name: 'Produto Inválido', cost: 5, price: 10, stock: 3, minStock: -1,
  });
  assert.strictEqual(badMin.status, 400);

  const badExpiry = await post('/api/products', {
    name: 'Produto Inválido', cost: 5, price: 10, stock: 3, expiryDate: '2026-02-30',
  });
  assert.strictEqual(badExpiry.status, 400);

  const badCategory = await post('/api/products', {
    name: 'Produto Inválido', category: 123, cost: 5, price: 10, stock: 3,
  });
  assert.strictEqual(badCategory.status, 400);
});

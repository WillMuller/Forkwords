// Forkwords — sistema de gestão e estoque
// API REST em Node.js + Express com painel web.
// Produtos, vendas (PDV), estoque, clientes, fornecedores, financeiro,
// relatórios, alertas inteligentes, previsão de demanda, promoções, usuários
// e comissão de vendedores.
// Os dados ficam salvos em data.json, na mesma pasta.

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// GET /api/health — verificação rápida de que a API está no ar (sem login,
// para monitoramento e Docker). Não expõe nenhum dado da empresa.
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'forkwords' });
});

// ---------- Persistência (arquivo JSON) ----------

function emptyData() {
  return {
    products: [],
    sales: [],
    customers: [],
    suppliers: [],
    finance: [],
    stockMovements: [],
    promotions: [],
    users: [],
    next: {
      product: 1,
      sale: 1,
      customer: 1,
      supplier: 1,
      finance: 1,
      movement: 1,
      promotion: 1,
      user: 1,
    },
  };
}

function loadData() {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const base = emptyData();
    for (const key of Object.keys(base)) {
      if (data[key] === undefined) data[key] = base[key];
    }
    return data;
  } catch {
    return emptyData();
  }
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// ---------- Utilidades ----------

function round2(value) {
  return Math.round(value * 100) / 100;
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function addMonths(dateStr, months) {
  const d = new Date(`${dateStr}T12:00:00`);
  const day = d.getDate();
  d.setMonth(d.getMonth() + months);
  // Se o mês não tem o dia (ex.: 31 de janeiro -> fevereiro), volta para o último dia.
  if (d.getDate() !== day) d.setDate(0);
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromStr, toStr) {
  const a = new Date(`${fromStr}T12:00:00`);
  const b = new Date(`${toStr}T12:00:00`);
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function onlyDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function waLink(phone, message) {
  const digits = onlyDigits(phone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

function marginOf(product) {
  if (!product.price || product.price <= 0) return 0;
  return round2(((product.price - product.cost) / product.price) * 100);
}

function presentProduct(product) {
  return { ...product, margin: marginOf(product) };
}

// ---------- Autenticação (login com PIN) ----------
// Sessões ficam só na memória do processo. O PIN é simples, pensado para
// uso interno de uma empresa pequena — não é autenticação de nível bancário.

const sessions = new Map(); // token -> userId

const ROLE_TABS = {
  dono: ['painel', 'produtos', 'estoque', 'vendas', 'clientes', 'fornecedores', 'financeiro', 'relatorios', 'alertas', 'previsao', 'promocoes', 'equipe'],
  vendedor: ['painel', 'vendas', 'clientes'],
  estoquista: ['painel', 'produtos', 'estoque', 'alertas', 'previsao'],
};

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    commissionRate: isNumber(user.commissionRate) ? user.commissionRate : 0,
    tabs: ROLE_TABS[user.role] || [],
  };
}

// Comissão do vendedor: percentual (0 a 100) sobre o total da venda,
// já com os descontos aplicados. Ausente vale 0 (sem comissão).
function parseCommissionRate(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (!isNumber(value) || value < 0 || value > 100) return null;
  return round2(value);
}

function commissionOf(sale, seller) {
  // Vendas novas guardam a comissão calculada na hora da venda (snapshot da
  // taxa); vendas antigas, sem esse campo, usam a taxa atual do vendedor.
  if (isNumber(sale.commission)) return sale.commission;
  const rate = seller && isNumber(seller.commissionRate) ? seller.commissionRate : 0;
  return round2((sale.total * rate) / 100);
}

function auth(req, res, next) {
  const token = req.headers['x-session-token'];
  if (!token || !sessions.has(token)) {
    return res.status(401).json({ error: 'Sessão inválida. Faça login novamente.' });
  }
  const data = loadData();
  const user = data.users.find((u) => u.id === sessions.get(token));
  if (!user) return res.status(401).json({ error: 'Sessão inválida. Faça login novamente.' });
  req.user = user;
  next();
}

function allow(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Seu perfil não tem permissão para essa ação.' });
    }
    next();
  };
}

// ---------- Setup e login ----------

// GET /api/setup-needed — diz se ainda falta criar a conta do dono
app.get('/api/setup-needed', (req, res) => {
  const data = loadData();
  res.json({ needed: data.users.length === 0 });
});

// POST /api/users/setup — cria a conta do dono (só quando não há nenhum usuário)
app.post('/api/users/setup', (req, res) => {
  const { name, pin } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Informe o nome do dono.' });
  }
  if (typeof pin !== 'string' || pin.trim().length < 4) {
    return res.status(400).json({ error: 'O PIN precisa ter pelo menos 4 dígitos.' });
  }
  const data = loadData();
  if (data.users.length > 0) {
    return res.status(400).json({ error: 'A conta do dono já foi criada.' });
  }
  const user = { id: data.next.user++, name: name.trim(), pin: pin.trim(), role: 'dono', commissionRate: 0, createdAt: new Date().toISOString() };
  data.users.push(user);
  saveData(data);
  const token = crypto.randomBytes(16).toString('hex');
  sessions.set(token, user.id);
  res.status(201).json({ token, user: publicUser(user) });
});

// POST /api/auth/login — entra com nome + PIN
app.post('/api/auth/login', (req, res) => {
  const { name, pin } = req.body || {};
  const data = loadData();
  const user = data.users.find(
    (u) => u.name.toLowerCase() === String(name || '').trim().toLowerCase() && u.pin === String(pin || '').trim()
  );
  if (!user) return res.status(401).json({ error: 'Nome ou PIN inválidos.' });
  const token = crypto.randomBytes(16).toString('hex');
  sessions.set(token, user.id);
  res.json({ token, user: publicUser(user) });
});

// POST /api/auth/logout — encerra a sessão
app.post('/api/auth/logout', auth, (req, res) => {
  sessions.delete(req.headers['x-session-token']);
  res.status(204).send();
});

// ---------- Equipe (usuários) ----------

// GET /api/users — lista a equipe (sem PIN)
app.get('/api/users', auth, allow('dono'), (req, res) => {
  const data = loadData();
  res.json(data.users.map(publicUser));
});

// POST /api/users — cadastra vendedor ou estoquista (só o dono)
app.post('/api/users', auth, allow('dono'), (req, res) => {
  const { name, pin, role, commissionRate } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Informe o nome.' });
  }
  if (typeof pin !== 'string' || pin.trim().length < 4) {
    return res.status(400).json({ error: 'O PIN precisa ter pelo menos 4 dígitos.' });
  }
  if (!['vendedor', 'estoquista'].includes(role)) {
    return res.status(400).json({ error: 'O perfil precisa ser vendedor ou estoquista.' });
  }
  const rate = parseCommissionRate(commissionRate);
  if (rate === null) {
    return res.status(400).json({ error: 'A comissão precisa ser um percentual de 0 a 100.' });
  }
  const data = loadData();
  if (data.users.some((u) => u.name.toLowerCase() === name.trim().toLowerCase())) {
    return res.status(400).json({ error: 'Já existe um usuário com esse nome.' });
  }
  const user = { id: data.next.user++, name: name.trim(), pin: pin.trim(), role, commissionRate: rate, createdAt: new Date().toISOString() };
  data.users.push(user);
  saveData(data);
  res.status(201).json(publicUser(user));
});

// PUT /api/users/:id/commission — define a comissão (%) do vendedor (só o dono).
// Vale para as próximas vendas; as já registradas mantêm a taxa da época.
app.put('/api/users/:id/commission', auth, allow('dono'), (req, res) => {
  const rate = parseCommissionRate((req.body || {}).commissionRate);
  if (rate === null || (req.body || {}).commissionRate === undefined) {
    return res.status(400).json({ error: 'A comissão precisa ser um percentual de 0 a 100.' });
  }
  const data = loadData();
  const user = data.users.find((u) => u.id === Number(req.params.id));
  if (!user) return res.status(404).json({ error: 'Usuário não encontrado.' });
  user.commissionRate = rate;
  saveData(data);
  res.json(publicUser(user));
});

// DELETE /api/users/:id — remove um usuário (só o dono; não remove o último dono)
app.delete('/api/users/:id', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const index = data.users.findIndex((u) => u.id === Number(req.params.id));
  if (index === -1) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const user = data.users[index];
  if (user.id === req.user.id) {
    return res.status(400).json({ error: 'Você não pode remover a sua própria conta.' });
  }
  if (user.role === 'dono' && data.users.filter((u) => u.role === 'dono').length <= 1) {
    return res.status(400).json({ error: 'Não dá para remover o único dono.' });
  }
  data.users.splice(index, 1);
  saveData(data);
  res.status(204).send();
});

// ---------- Produtos ----------

function validateProduct(body) {
  if (!body || typeof body.name !== 'string' || !body.name.trim()) {
    return 'O produto precisa de um nome.';
  }
  if (!isNumber(body.cost) || body.cost < 0) {
    return 'O custo precisa ser um número maior ou igual a zero.';
  }
  if (!isNumber(body.price) || body.price < 0) {
    return 'O preço precisa ser um número maior ou igual a zero.';
  }
  if (body.wholesalePrice !== undefined && body.wholesalePrice !== null && (!isNumber(body.wholesalePrice) || body.wholesalePrice < 0)) {
    return 'O preço de atacado precisa ser um número maior ou igual a zero.';
  }
  if (!Number.isInteger(body.stock) || body.stock < 0) {
    return 'O estoque precisa ser um número inteiro maior ou igual a zero.';
  }
  if (body.minStock !== undefined && body.minStock !== null &&
      (!Number.isInteger(body.minStock) || body.minStock < 0)) {
    return 'O estoque mínimo precisa ser um número inteiro maior ou igual a zero.';
  }
  if (body.category !== undefined && typeof body.category !== 'string') {
    return 'A categoria precisa ser um texto.';
  }
  if (body.sku !== undefined && typeof body.sku !== 'string') {
    return 'O código (SKU) precisa ser um texto.';
  }
  if (body.expiryDate) {
    const expiry = typeof body.expiryDate === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(body.expiryDate) &&
      new Date(`${body.expiryDate}T12:00:00Z`).toISOString().slice(0, 10) === body.expiryDate;
    if (!expiry) return 'A data de validade precisa ser uma data válida (AAAA-MM-DD).';
  }
  return null;
}

function productFromBody(data, body) {
  return {
    id: data.next.product++,
    name: body.name.trim(),
    sku: typeof body.sku === 'string' ? body.sku.trim() : '',
    category: body.category || 'Geral',
    cost: body.cost,
    price: body.price,
    wholesalePrice: isNumber(body.wholesalePrice) ? body.wholesalePrice : null,
    wholesaleMinQty: Number.isInteger(body.wholesaleMinQty) && body.wholesaleMinQty > 0 ? body.wholesaleMinQty : null,
    supplierId: Number.isInteger(body.supplierId) ? body.supplierId : null,
    stock: body.stock,
    minStock: Number.isInteger(body.minStock) ? body.minStock : 0,
    expiryDate: typeof body.expiryDate === 'string' ? body.expiryDate : '',
    createdAt: new Date().toISOString(),
  };
}

// GET /api/products — lista (com busca por nome, categoria ou SKU)
app.get('/api/products', auth, (req, res) => {
  const data = loadData();
  const q = String(req.query.q || '').trim().toLowerCase();
  let products = data.products;
  if (q) {
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        String(p.sku || '').toLowerCase().includes(q)
    );
  }
  res.json(products.map(presentProduct));
});

// GET /api/products/barcode/:sku — busca por código de barras (PDV)
app.get('/api/products/barcode/:sku', auth, (req, res) => {
  const data = loadData();
  const product = data.products.find((p) => String(p.sku || '') === String(req.params.sku));
  if (!product) return res.status(404).json({ error: 'Nenhum produto com esse código.' });
  res.json(presentProduct(product));
});

// GET /api/products/:id
app.get('/api/products/:id', auth, (req, res) => {
  const data = loadData();
  const product = data.products.find((p) => p.id === Number(req.params.id));
  if (!product) return res.status(404).json({ error: 'Produto não encontrado.' });
  res.json(presentProduct(product));
});

// POST /api/products
app.post('/api/products', auth, allow('dono', 'estoquista'), (req, res) => {
  const error = validateProduct(req.body);
  if (error) return res.status(400).json({ error });
  const data = loadData();
  if (req.body.sku && data.products.some((p) => p.sku === String(req.body.sku).trim())) {
    return res.status(400).json({ error: 'Já existe um produto com esse código (SKU).' });
  }
  const product = productFromBody(data, req.body);
  data.products.push(product);
  saveData(data);
  res.status(201).json(presentProduct(product));
});

// PUT /api/products/:id
app.put('/api/products/:id', auth, allow('dono', 'estoquista'), (req, res) => {
  const error = validateProduct(req.body);
  if (error) return res.status(400).json({ error });
  const data = loadData();
  const product = data.products.find((p) => p.id === Number(req.params.id));
  if (!product) return res.status(404).json({ error: 'Produto não encontrado.' });
  if (req.body.sku && data.products.some((p) => p.id !== product.id && p.sku === String(req.body.sku).trim())) {
    return res.status(400).json({ error: 'Já existe um produto com esse código (SKU).' });
  }
  const updated = productFromBody(data, req.body);
  updated.id = product.id;
  updated.createdAt = product.createdAt;
  Object.assign(product, updated);
  saveData(data);
  res.json(presentProduct(product));
});

// DELETE /api/products/:id
app.delete('/api/products/:id', auth, allow('dono', 'estoquista'), (req, res) => {
  const data = loadData();
  const index = data.products.findIndex((p) => p.id === Number(req.params.id));
  if (index === -1) return res.status(404).json({ error: 'Produto não encontrado.' });
  data.products.splice(index, 1);
  saveData(data);
  res.status(204).send();
});

// ---------- Estoque ----------

function recordMovement(data, productId, type, quantity, reason) {
  const movement = {
    id: data.next.movement++,
    productId,
    type, // 'entrada' | 'saida'
    quantity,
    reason,
    createdAt: new Date().toISOString(),
  };
  data.stockMovements.push(movement);
  return movement;
}

// GET /api/stock — saldos com alertas de mínimo
app.get('/api/stock', auth, (req, res) => {
  const data = loadData();
  res.json(
    data.products.map((p) => ({
      ...presentProduct(p),
      low: p.stock <= p.minStock,
      out: p.stock === 0,
    }))
  );
});

// GET /api/stock/reorder — lista de reposição: produtos no mínimo ou abaixo,
// com a quantidade sugerida para voltar ao dobro do estoque mínimo.
app.get('/api/stock/reorder', auth, (req, res) => {
  const data = loadData();
  const items = data.products
    .filter((p) => p.minStock > 0 && p.stock <= p.minStock)
    .map((p) => ({
      ...presentProduct(p),
      suggestedQuantity: p.minStock * 2 - p.stock,
      estimatedCost: Math.round((p.minStock * 2 - p.stock) * (p.cost || 0) * 100) / 100,
    }))
    .sort((a, b) => a.stock - b.stock);
  res.json({
    items,
    totalEstimatedCost: Math.round(items.reduce((sum, i) => sum + i.estimatedCost, 0) * 100) / 100,
  });
});

// GET /api/stock/movements — histórico de movimentações
app.get('/api/stock/movements', auth, (req, res) => {
  const data = loadData();
  const movements = [...data.stockMovements].reverse();
  const productId = Number(req.query.productId);
  const filtered = Number.isInteger(productId) ? movements.filter((m) => m.productId === productId) : movements;
  res.json(
    filtered.slice(0, 200).map((m) => {
      const product = data.products.find((p) => p.id === m.productId);
      return { ...m, productName: product ? product.name : 'Produto removido' };
    })
  );
});

// POST /api/stock/adjust — entrada ou saída manual de estoque
// body: { productId, type: 'entrada' | 'saida', quantity, reason }
app.post('/api/stock/adjust', auth, allow('dono', 'estoquista'), (req, res) => {
  const { productId, type, quantity, reason } = req.body || {};
  if (!['entrada', 'saida'].includes(type)) {
    return res.status(400).json({ error: 'O tipo precisa ser entrada ou saída.' });
  }
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return res.status(400).json({ error: 'A quantidade precisa ser um número inteiro maior que zero.' });
  }
  const data = loadData();
  const product = data.products.find((p) => p.id === Number(productId));
  if (!product) return res.status(404).json({ error: 'Produto não encontrado.' });
  if (type === 'saida' && product.stock < quantity) {
    return res.status(400).json({ error: `Estoque insuficiente para ${product.name}.` });
  }
  product.stock += type === 'entrada' ? quantity : -quantity;
  const movement = recordMovement(data, product.id, type, quantity, reason || 'Ajuste manual');
  saveData(data);
  res.status(201).json({ product: presentProduct(product), movement });
});

// ---------- Clientes ----------

function validatePerson(body, label) {
  if (!body || typeof body.name !== 'string' || !body.name.trim()) {
    return `O ${label} precisa de um nome.`;
  }
  return null;
}

function personFromBody(data, body, nextKey) {
  return {
    id: data.next[nextKey]++,
    name: body.name.trim(),
    phone: typeof body.phone === 'string' ? body.phone.trim() : '',
    email: typeof body.email === 'string' ? body.email.trim() : '',
    document: typeof body.document === 'string' ? body.document.trim() : '',
    address: typeof body.address === 'string' ? body.address.trim() : '',
    notes: typeof body.notes === 'string' ? body.notes.trim() : '',
    createdAt: new Date().toISOString(),
  };
}

// GET /api/customers — lista clientes
app.get('/api/customers', auth, (req, res) => {
  const data = loadData();
  res.json(data.customers);
});

// POST /api/customers
app.post('/api/customers', auth, allow('dono', 'vendedor'), (req, res) => {
  const error = validatePerson(req.body, 'cliente');
  if (error) return res.status(400).json({ error });
  const data = loadData();
  const customer = personFromBody(data, req.body, 'customer');
  data.customers.push(customer);
  saveData(data);
  res.status(201).json(customer);
});

// PUT /api/customers/:id
app.put('/api/customers/:id', auth, allow('dono', 'vendedor'), (req, res) => {
  const error = validatePerson(req.body, 'cliente');
  if (error) return res.status(400).json({ error });
  const data = loadData();
  const customer = data.customers.find((c) => c.id === Number(req.params.id));
  if (!customer) return res.status(404).json({ error: 'Cliente não encontrado.' });
  const updated = personFromBody(data, req.body, 'customer');
  updated.id = customer.id;
  updated.createdAt = customer.createdAt;
  Object.assign(customer, updated);
  saveData(data);
  res.json(customer);
});

// DELETE /api/customers/:id
app.delete('/api/customers/:id', auth, allow('dono', 'vendedor'), (req, res) => {
  const data = loadData();
  const index = data.customers.findIndex((c) => c.id === Number(req.params.id));
  if (index === -1) return res.status(404).json({ error: 'Cliente não encontrado.' });
  data.customers.splice(index, 1);
  saveData(data);
  res.status(204).send();
});

// ---------- Fornecedores ----------

// GET /api/suppliers — lista fornecedores
app.get('/api/suppliers', auth, (req, res) => {
  const data = loadData();
  res.json(data.suppliers);
});

// POST /api/suppliers
app.post('/api/suppliers', auth, allow('dono'), (req, res) => {
  const error = validatePerson(req.body, 'fornecedor');
  if (error) return res.status(400).json({ error });
  const data = loadData();
  const supplier = personFromBody(data, req.body, 'supplier');
  data.suppliers.push(supplier);
  saveData(data);
  res.status(201).json(supplier);
});

// PUT /api/suppliers/:id
app.put('/api/suppliers/:id', auth, allow('dono'), (req, res) => {
  const error = validatePerson(req.body, 'fornecedor');
  if (error) return res.status(400).json({ error });
  const data = loadData();
  const supplier = data.suppliers.find((s) => s.id === Number(req.params.id));
  if (!supplier) return res.status(404).json({ error: 'Fornecedor não encontrado.' });
  const updated = personFromBody(data, req.body, 'supplier');
  updated.id = supplier.id;
  updated.createdAt = supplier.createdAt;
  Object.assign(supplier, updated);
  saveData(data);
  res.json(supplier);
});

// DELETE /api/suppliers/:id
app.delete('/api/suppliers/:id', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const index = data.suppliers.findIndex((s) => s.id === Number(req.params.id));
  if (index === -1) return res.status(404).json({ error: 'Fornecedor não encontrado.' });
  data.suppliers.splice(index, 1);
  saveData(data);
  res.status(204).send();
});

// ---------- Vendas (PDV) ----------

const PAYMENTS = ['dinheiro', 'pix', 'cartao', 'boleto'];

// Preço unitário: atacado vale quando a quantidade atinge o mínimo do produto.
function unitPriceFor(product, quantity, mode) {
  if (
    mode === 'atacado' &&
    isNumber(product.wholesalePrice) &&
    product.wholesalePrice > 0 &&
    Number.isInteger(product.wholesaleMinQty) &&
    quantity >= product.wholesaleMinQty
  ) {
    return product.wholesalePrice;
  }
  return product.price;
}

// Aplica promoções ativas ao carrinho e devolve o desconto total + o que foi aplicado.
function applyPromotions(data, saleItems) {
  let discount = 0;
  const applied = [];
  const active = data.promotions.filter((p) => p.active !== false);

  // Desconto por quantidade: X% off num produto a partir de N unidades
  for (const promo of active.filter((p) => p.type === 'desconto')) {
    const item = saleItems.find((i) => i.productId === promo.productId);
    if (item && item.quantity >= promo.minQuantity) {
      const value = round2((item.subtotal * promo.discountPercent) / 100);
      if (value > 0) {
        discount = round2(discount + value);
        applied.push({ promotionId: promo.id, description: `${promo.discountPercent}% off em ${item.name}`, value });
      }
    }
  }

  // Combo: preço fechado levando 1 unidade de cada produto do combo
  for (const promo of active.filter((p) => p.type === 'combo')) {
    const comboItems = (promo.productIds || [])
      .map((id) => saleItems.find((i) => i.productId === id))
      .filter(Boolean);
    if (promo.productIds && comboItems.length === promo.productIds.length && comboItems.length > 0) {
      const combos = Math.min(...comboItems.map((i) => i.quantity));
      const normal = comboItems.reduce((sum, i) => sum + i.unitPrice, 0);
      const value = round2((normal - promo.fixedPrice) * combos);
      if (value > 0) {
        discount = round2(discount + value);
        applied.push({
          promotionId: promo.id,
          description: `Combo ${comboItems.map((i) => i.name).join(' + ')} por R$ ${promo.fixedPrice.toFixed(2)}`,
          value,
        });
      }
    }
  }

  return { discount, applied };
}

// GET /api/sales — lista as vendas (com itens)
app.get('/api/sales', auth, (req, res) => {
  const data = loadData();
  res.json([...data.sales].reverse());
});

// GET /api/sales/:id
app.get('/api/sales/:id', auth, (req, res) => {
  const data = loadData();
  const sale = data.sales.find((s) => s.id === Number(req.params.id));
  if (!sale) return res.status(404).json({ error: 'Venda não encontrada.' });
  res.json(sale);
});

// POST /api/sales — registra uma venda e baixa o estoque
// body: { items: [{ productId, quantity }], mode: 'varejo' | 'atacado',
//         discount, customerId, payment, dueDate }
app.post('/api/sales', auth, allow('dono', 'vendedor'), (req, res) => {
  const { items, mode, discount, customerId, payment, dueDate } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'A venda precisa de pelo menos um item.' });
  }
  if (!PAYMENTS.includes(payment)) {
    return res.status(400).json({ error: 'Forma de pagamento inválida.' });
  }
  const saleMode = mode === 'atacado' ? 'atacado' : 'varejo';
  if (discount !== undefined && (!isNumber(discount) || discount < 0)) {
    return res.status(400).json({ error: 'O desconto precisa ser um número maior ou igual a zero.' });
  }

  const data = loadData();
  const saleItems = [];

  // Valida tudo antes de mexer no estoque
  for (const item of items) {
    const product = data.products.find((p) => p.id === Number(item.productId));
    if (!product) {
      return res.status(400).json({ error: `Produto ${item.productId} não encontrado.` });
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      return res.status(400).json({ error: 'A quantidade precisa ser um número inteiro maior que zero.' });
    }
    if (product.stock < item.quantity) {
      return res.status(400).json({ error: `Estoque insuficiente para ${product.name}.` });
    }
    const unitPrice = unitPriceFor(product, item.quantity, saleMode);
    saleItems.push({
      productId: product.id,
      name: product.name,
      unitPrice,
      quantity: item.quantity,
      subtotal: round2(unitPrice * item.quantity),
    });
  }

  const subtotal = round2(saleItems.reduce((sum, i) => sum + i.subtotal, 0));
  const { discount: promoDiscount, applied } = applyPromotions(data, saleItems);
  const manualDiscount = round2(discount || 0);
  const totalDiscount = round2(Math.min(subtotal, promoDiscount + manualDiscount));
  const total = round2(subtotal - totalDiscount);

  // Baixa o estoque só depois de validar todos os itens
  for (const item of saleItems) {
    const product = data.products.find((p) => p.id === item.productId);
    product.stock -= item.quantity;
  }

  const seller = data.users.find((u) => u.id === req.user.id) || req.user;
  const commissionRate = isNumber(seller.commissionRate) ? seller.commissionRate : 0;

  const sale = {
    id: data.next.sale++,
    items: saleItems,
    subtotal,
    discount: totalDiscount,
    appliedPromotions: applied,
    total,
    mode: saleMode,
    payment,
    customerId: Number.isInteger(customerId) ? customerId : null,
    sellerId: req.user.id,
    sellerName: seller.name,
    commissionRate,
    commission: round2((total * commissionRate) / 100),
    createdAt: new Date().toISOString(),
    cancelled: false,
    financeId: null,
  };
  data.sales.push(sale);

  for (const item of saleItems) {
    recordMovement(data, item.productId, 'saida', item.quantity, `Venda #${sale.id}`);
  }

  // Venda no boleto gera uma conta a receber sozinha
  if (payment === 'boleto') {
    const receivable = {
      id: data.next.finance++,
      type: 'receber',
      description: `Venda #${sale.id} no boleto`,
      amount: total,
      dueDate: typeof dueDate === 'string' && dueDate ? dueDate : addDays(todayStr(), 30),
      status: 'pendente',
      customerId: sale.customerId,
      supplierId: null,
      saleId: sale.id,
      recurring: false,
      recurringSeries: null,
      installmentGroup: null,
      installmentLabel: '',
      attachments: [],
      createdAt: new Date().toISOString(),
    };
    data.finance.push(receivable);
    sale.financeId = receivable.id;
  }

  saveData(data);
  res.status(201).json(sale);
});

// POST /api/sales/:id/cancel — cancela uma venda e devolve o estoque
app.post('/api/sales/:id/cancel', auth, allow('dono', 'vendedor'), (req, res) => {
  const data = loadData();
  const sale = data.sales.find((s) => s.id === Number(req.params.id));
  if (!sale) return res.status(404).json({ error: 'Venda não encontrada.' });
  if (sale.cancelled) return res.status(400).json({ error: 'Essa venda já foi cancelada.' });

  for (const item of sale.items) {
    const product = data.products.find((p) => p.id === item.productId);
    if (product) {
      product.stock += item.quantity;
      recordMovement(data, item.productId, 'entrada', item.quantity, `Cancelamento da venda #${sale.id}`);
    }
  }
  if (sale.financeId) {
    const bill = data.finance.find((f) => f.id === sale.financeId);
    if (bill && bill.status === 'pendente') bill.status = 'cancelado';
  }
  sale.cancelled = true;
  saveData(data);
  res.json(sale);
});

// ---------- Financeiro (contas a pagar e a receber) ----------

function splitInstallments(total, count, firstDueDate) {
  const totalCents = Math.round(total * 100);
  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;
  const parts = [];
  for (let i = 0; i < count; i++) {
    const cents = base + (i < remainder ? 1 : 0);
    parts.push({
      amount: cents / 100,
      dueDate: addMonths(firstDueDate, i),
      label: `Parcela ${i + 1}/${count}`,
    });
  }
  return parts;
}

function validateBill(body) {
  if (!body || !['pagar', 'receber'].includes(body.type)) {
    return 'O tipo precisa ser pagar ou receber.';
  }
  if (typeof body.description !== 'string' || !body.description.trim()) {
    return 'A conta precisa de uma descrição.';
  }
  if (!isNumber(body.amount) || body.amount <= 0) {
    return 'O valor precisa ser um número maior que zero.';
  }
  if (typeof body.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)) {
    return 'A data de vencimento precisa estar no formato AAAA-MM-DD.';
  }
  if (body.installments !== undefined && body.installments !== null) {
    if (!Number.isInteger(body.installments) || body.installments < 2 || body.installments > 24) {
      return 'O parcelamento precisa ser de 2 a 24 parcelas.';
    }
  }
  return null;
}

function billFromParts(data, body, part) {
  return {
    id: data.next.finance++,
    type: body.type,
    description: body.description.trim(),
    amount: part.amount,
    dueDate: part.dueDate,
    status: 'pendente',
    customerId: Number.isInteger(body.customerId) ? body.customerId : null,
    supplierId: Number.isInteger(body.supplierId) ? body.supplierId : null,
    saleId: null,
    recurring: !!body.recurring,
    recurringSeries: body.recurring ? `rec-${Date.now()}-${Math.floor(Math.random() * 1000)}` : null,
    installmentGroup: part.group,
    installmentLabel: part.label,
    attachments: [],
    createdAt: new Date().toISOString(),
  };
}

// GET /api/finance — lista contas (filtros: type, status)
app.get('/api/finance', auth, (req, res) => {
  const data = loadData();
  let bills = [...data.finance].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  if (req.query.type) bills = bills.filter((b) => b.type === req.query.type);
  if (req.query.status) bills = bills.filter((b) => b.status === req.query.status);
  res.json(bills);
});

// GET /api/finance/:id
app.get('/api/finance/:id', auth, (req, res) => {
  const data = loadData();
  const bill = data.finance.find((f) => f.id === Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Conta não encontrada.' });
  res.json(bill);
});

// POST /api/finance — lança uma conta (com parcelamento opcional)
// body: { type, description, amount, dueDate, customerId, supplierId,
//         recurring, installments }
app.post('/api/finance', auth, allow('dono'), (req, res) => {
  const error = validateBill(req.body);
  if (error) return res.status(400).json({ error });
  const data = loadData();
  const created = [];

  if (req.body.installments) {
    const group = `parc-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const parts = splitInstallments(req.body.amount, req.body.installments, req.body.dueDate);
    for (const part of parts) {
      const bill = billFromParts(data, req.body, { ...part, group });
      data.finance.push(bill);
      created.push(bill);
    }
  } else {
    const bill = billFromParts(data, req.body, {
      amount: round2(req.body.amount),
      dueDate: req.body.dueDate,
      group: null,
      label: '',
    });
    data.finance.push(bill);
    created.push(bill);
  }

  saveData(data);
  res.status(201).json(created.length === 1 ? created[0] : created);
});

// POST /api/finance/:id/settle — dá baixa (paga ou recebe) uma conta.
// Conta recorrente gera sozinha a conta do mês seguinte.
app.post('/api/finance/:id/settle', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const bill = data.finance.find((f) => f.id === Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Conta não encontrada.' });
  if (bill.status !== 'pendente') {
    return res.status(400).json({ error: 'Essa conta não está pendente.' });
  }
  bill.status = 'pago';
  bill.paidAt = new Date().toISOString();

  let nextBill = null;
  if (bill.recurring) {
    nextBill = {
      ...bill,
      id: data.next.finance++,
      dueDate: addMonths(bill.dueDate, 1),
      status: 'pendente',
      paidAt: undefined,
      createdAt: new Date().toISOString(),
    };
    delete nextBill.paidAt;
    data.finance.push(nextBill);
  }

  saveData(data);
  res.json({ bill, nextBill });
});

// POST /api/finance/:id/recurring — liga ou desliga a repetição mensal
app.post('/api/finance/:id/recurring', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const bill = data.finance.find((f) => f.id === Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Conta não encontrada.' });
  bill.recurring = !!req.body.recurring;
  if (bill.recurring && !bill.recurringSeries) {
    bill.recurringSeries = `rec-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  }
  saveData(data);
  res.json(bill);
});

// POST /api/finance/:id/cancel — cancela uma conta pendente
app.post('/api/finance/:id/cancel', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const bill = data.finance.find((f) => f.id === Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Conta não encontrada.' });
  if (bill.status !== 'pendente') {
    return res.status(400).json({ error: 'Essa conta não está pendente.' });
  }
  bill.status = 'cancelado';
  saveData(data);
  res.json(bill);
});

// POST /api/finance/:id/attachments — registra um anexo (boleto ou comprovante)
// body: { name, kind: 'boleto' | 'comprovante', size }
// Guarda só os dados do anexo; o arquivo em si fica com o usuário.
app.post('/api/finance/:id/attachments', auth, allow('dono'), (req, res) => {
  const { name, kind, size } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Informe o nome do arquivo.' });
  }
  if (!['boleto', 'comprovante'].includes(kind)) {
    return res.status(400).json({ error: 'O tipo precisa ser boleto ou comprovante.' });
  }
  const data = loadData();
  const bill = data.finance.find((f) => f.id === Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Conta não encontrada.' });
  const attachment = {
    name: name.trim(),
    kind,
    size: Number.isInteger(size) ? size : null,
    addedAt: new Date().toISOString(),
  };
  bill.attachments.push(attachment);
  saveData(data);
  res.status(201).json(attachment);
});

// DELETE /api/finance/:id/attachments/:index — remove um anexo
app.delete('/api/finance/:id/attachments/:index', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const bill = data.finance.find((f) => f.id === Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Conta não encontrada.' });
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || index < 0 || index >= bill.attachments.length) {
    return res.status(404).json({ error: 'Anexo não encontrado.' });
  }
  bill.attachments.splice(index, 1);
  saveData(data);
  res.status(204).send();
});

// ---------- Relatórios ----------

function activeSalesInPeriod(data, days) {
  const from = addDays(todayStr(), -days + 1);
  return data.sales.filter((s) => !s.cancelled && s.createdAt.slice(0, 10) >= from);
}

function salesByDay(sales, days) {
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(todayStr(), -i);
    series.push({
      day,
      label: new Date(`${day}T12:00:00`).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
      total: round2(sales.filter((s) => s.createdAt.slice(0, 10) === day).reduce((sum, s) => sum + s.total, 0)),
      count: sales.filter((s) => s.createdAt.slice(0, 10) === day).length,
    });
  }
  return series;
}

// GET /api/reports/sales?days=7|30|90 — vendas do período, lucro, giro e curva ABC
app.get('/api/reports/sales', auth, (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const data = loadData();
  const sales = activeSalesInPeriod(data, days);

  const total = round2(sales.reduce((sum, s) => sum + s.total, 0));
  let profit = 0;
  const byProduct = {};
  const byCategory = {};
  let unitsSold = 0;

  for (const sale of sales) {
    for (const item of sale.items) {
      const product = data.products.find((p) => p.id === item.productId);
      const cost = product ? product.cost : 0;
      const category = product ? product.category : 'Geral';
      profit += round2((item.unitPrice - cost) * item.quantity);
      unitsSold += item.quantity;
      byCategory[category] = round2((byCategory[category] || 0) + item.subtotal);
      if (!byProduct[item.name]) {
        byProduct[item.name] = { name: item.name, quantity: 0, revenue: 0, profit: 0 };
      }
      byProduct[item.name].quantity += item.quantity;
      byProduct[item.name].revenue = round2(byProduct[item.name].revenue + item.subtotal);
      byProduct[item.name].profit = round2(byProduct[item.name].profit + (item.unitPrice - cost) * item.quantity);
    }
  }
  profit = round2(profit);

  const mostProfitable = Object.values(byProduct).sort((a, b) => b.profit - a.profit).slice(0, 10);

  // Giro de estoque do período: unidades vendidas / estoque atual
  const totalStock = data.products.reduce((sum, p) => sum + p.stock, 0);
  const turnover = totalStock > 0 ? round2(unitsSold / totalStock) : 0;

  // Curva ABC por faturamento: A até 80%, B até 95%, C o resto
  const byRevenue = Object.values(byProduct).sort((a, b) => b.revenue - a.revenue);
  let cumulative = 0;
  const abc = byRevenue.map((p) => {
    cumulative = round2(cumulative + p.revenue);
    const share = total > 0 ? cumulative / total : 0;
    return { ...p, class: share <= 0.8 ? 'A' : share <= 0.95 ? 'B' : 'C' };
  });

  res.json({
    days,
    total,
    profit,
    salesCount: sales.length,
    unitsSold,
    turnover,
    daily: salesByDay(sales, days),
    mostProfitable,
    byCategory,
    abc,
  });
});

// GET /api/reports/sales.csv?days=30 — exporta o relatório em CSV (abre no Excel)
app.get('/api/reports/sales.csv', auth, (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const data = loadData();
  const sales = activeSalesInPeriod(data, days);
  const lines = ['dia;vendas;valor_total'];
  for (const row of salesByDay(sales, days)) {
    lines.push(`${row.day};${row.count};${row.total.toFixed(2).replace('.', ',')}`);
  }
  lines.push('');
  lines.push('produto;quantidade;faturamento;lucro');
  const byProduct = {};
  for (const sale of sales) {
    for (const item of sale.items) {
      const product = data.products.find((p) => p.id === item.productId);
      const cost = product ? product.cost : 0;
      if (!byProduct[item.name]) byProduct[item.name] = { name: item.name, quantity: 0, revenue: 0, profit: 0 };
      byProduct[item.name].quantity += item.quantity;
      byProduct[item.name].revenue = round2(byProduct[item.name].revenue + item.subtotal);
      byProduct[item.name].profit = round2(byProduct[item.name].profit + (item.unitPrice - cost) * item.quantity);
    }
  }
  for (const p of Object.values(byProduct).sort((a, b) => b.revenue - a.revenue)) {
    lines.push(`${p.name};${p.quantity};${p.revenue.toFixed(2).replace('.', ',')};${p.profit.toFixed(2).replace('.', ',')}`);
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="forkwords-relatorio-${days}dias.csv"`);
  res.send(`\uFEFF${lines.join('\n')}`);
});

// GET /api/reports/commissions?days=7|30|90 — comissão por vendedor no período.
// O dono vê a equipe toda (inclusive quem não vendeu); o vendedor vê só a dele.
// Vendas canceladas não geram comissão.
app.get('/api/reports/commissions', auth, allow('dono', 'vendedor'), (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const data = loadData();
  const sales = activeSalesInPeriod(data, days);

  const visible = req.user.role === 'dono' ? data.users : data.users.filter((u) => u.id === req.user.id);
  const rows = new Map(
    visible.map((u) => [
      u.id,
      {
        sellerId: u.id,
        name: u.name,
        role: u.role,
        commissionRate: isNumber(u.commissionRate) ? u.commissionRate : 0,
        salesCount: 0,
        revenue: 0,
        commission: 0,
      },
    ])
  );

  for (const sale of sales) {
    if (req.user.role !== 'dono' && sale.sellerId !== req.user.id) continue;
    // Vendedor removido da equipe continua no relatório pelo nome da venda.
    if (!rows.has(sale.sellerId)) {
      rows.set(sale.sellerId, {
        sellerId: sale.sellerId,
        name: sale.sellerName || 'Vendedor removido',
        role: 'vendedor',
        commissionRate: isNumber(sale.commissionRate) ? sale.commissionRate : 0,
        salesCount: 0,
        revenue: 0,
        commission: 0,
      });
    }
    const row = rows.get(sale.sellerId);
    const seller = data.users.find((u) => u.id === sale.sellerId);
    row.salesCount += 1;
    row.revenue = round2(row.revenue + sale.total);
    row.commission = round2(row.commission + commissionOf(sale, seller));
  }

  const totalRevenue = round2([...rows.values()].reduce((sum, r) => sum + r.revenue, 0));
  const sellers = [...rows.values()]
    .map((r) => ({
      ...r,
      avgTicket: r.salesCount > 0 ? round2(r.revenue / r.salesCount) : 0,
      share: totalRevenue > 0 ? round2((r.revenue / totalRevenue) * 100) : 0,
    }))
    .sort((a, b) => b.commission - a.commission || b.revenue - a.revenue);

  res.json({
    days,
    totalRevenue,
    totalCommission: round2(sellers.reduce((sum, r) => sum + r.commission, 0)),
    salesCount: sellers.reduce((sum, r) => sum + r.salesCount, 0),
    sellers,
  });
});

// ---------- Alertas inteligentes ----------

function avgDailySales(data, productId, days) {
  const from = addDays(todayStr(), -days + 1);
  let units = 0;
  for (const sale of data.sales) {
    if (sale.cancelled || sale.createdAt.slice(0, 10) < from) continue;
    for (const item of sale.items) {
      if (item.productId === productId) units += item.quantity;
    }
  }
  return units / days;
}

// GET /api/alerts — parados, vencendo, acabando, contas e sugestão de compra
app.get('/api/alerts', auth, (req, res) => {
  const data = loadData();
  const today = todayStr();
  const from30 = addDays(today, -29);

  const soldRecently = new Set();
  for (const sale of data.sales) {
    if (sale.cancelled || sale.createdAt.slice(0, 10) < from30) continue;
    for (const item of sale.items) soldRecently.add(item.productId);
  }

  const slow = data.products
    .filter((p) => p.stock > 0 && !soldRecently.has(p.id))
    .map((p) => ({ productId: p.id, name: p.name, stock: p.stock, reason: 'Sem vendas nos últimos 30 dias' }));

  const expiring = data.products
    .filter((p) => p.stock > 0 && p.expiryDate && daysBetween(today, p.expiryDate) >= 0 && daysBetween(today, p.expiryDate) <= 30)
    .map((p) => ({ productId: p.id, name: p.name, stock: p.stock, expiryDate: p.expiryDate, daysLeft: daysBetween(today, p.expiryDate) }));

  const runningOut = data.products
    .map((p) => {
      const daily = avgDailySales(data, p.id, 30);
      if (daily <= 0) return null;
      const daysLeft = Math.floor(p.stock / daily);
      return daysLeft < 10
        ? { productId: p.id, name: p.name, stock: p.stock, dailySales: round2(daily), daysLeft }
        : null;
    })
    .filter(Boolean);

  const lowStock = data.products
    .filter((p) => p.stock <= p.minStock)
    .map((p) => ({ productId: p.id, name: p.name, stock: p.stock, minStock: p.minStock }));

  const billsDue = data.finance
    .filter((f) => f.status === 'pendente' && daysBetween(today, f.dueDate) <= 7)
    .map((f) => ({
      id: f.id,
      type: f.type,
      description: f.description,
      amount: f.amount,
      dueDate: f.dueDate,
      overdue: daysBetween(today, f.dueDate) < 0,
    }));

  // Sugestão de compra: 15 dias de venda média menos o estoque atual
  const purchaseSuggestion = data.products
    .map((p) => {
      const daily = avgDailySales(data, p.id, 30);
      if (daily <= 0) return null;
      const suggested = Math.max(0, Math.ceil(daily * 15 - p.stock));
      if (suggested <= 0) return null;
      const supplier = data.suppliers.find((s) => s.id === p.supplierId);
      return {
        productId: p.id,
        name: p.name,
        suggested,
        estimatedCost: round2(suggested * p.cost),
        supplierId: p.supplierId,
        supplierName: supplier ? supplier.name : '',
        supplierPhone: supplier ? supplier.phone : '',
      };
    })
    .filter(Boolean);

  res.json({ slow, expiring, runningOut, lowStock, billsDue, purchaseSuggestion });
});

// ---------- Previsão de demanda ----------

// GET /api/forecast — demanda dos próximos 7 dias por produto
app.get('/api/forecast', auth, (req, res) => {
  const data = loadData();
  const items = [];
  const bySupplier = {};

  for (const product of data.products) {
    const daily30 = avgDailySales(data, product.id, 30);
    if (daily30 <= 0) continue;
    const daily7 = avgDailySales(data, product.id, 7);
    const dailyPrev7 = (() => {
      const from = addDays(todayStr(), -14);
      const to = addDays(todayStr(), -8);
      let units = 0;
      for (const sale of data.sales) {
        if (sale.cancelled) continue;
        const day = sale.createdAt.slice(0, 10);
        if (day < from || day > to) continue;
        for (const item of sale.items) {
          if (item.productId === product.id) units += item.quantity;
        }
      }
      return units / 7;
    })();

    let trend = 'estável';
    if (dailyPrev7 > 0) {
      if (daily7 > dailyPrev7 * 1.2) trend = 'subindo';
      else if (daily7 < dailyPrev7 * 0.8) trend = 'caindo';
    }

    const daysWithSales = new Set();
    const from30 = addDays(todayStr(), -29);
    for (const sale of data.sales) {
      if (sale.cancelled || sale.createdAt.slice(0, 10) < from30) continue;
      if (sale.items.some((i) => i.productId === product.id)) daysWithSales.add(sale.createdAt.slice(0, 10));
    }
    const confidence = daysWithSales.size >= 10 ? 'alta' : daysWithSales.size >= 4 ? 'média' : 'baixa';

    const demand7 = Math.max(0, Math.round(daily30 * 7));
    const suggested = Math.max(0, Math.ceil(daily30 * 15 - product.stock));
    const supplier = data.suppliers.find((s) => s.id === product.supplierId);

    const item = {
      productId: product.id,
      name: product.name,
      stock: product.stock,
      dailySales: round2(daily30),
      trend,
      confidence,
      demand7,
      suggested,
      supplierId: product.supplierId,
      supplierName: supplier ? supplier.name : '',
    };
    items.push(item);

    if (suggested > 0 && product.supplierId) {
      if (!bySupplier[product.supplierId]) {
        bySupplier[product.supplierId] = { supplierId: product.supplierId, supplierName: item.supplierName, items: [], totalCost: 0 };
      }
      bySupplier[product.supplierId].items.push({ productId: product.id, name: product.name, quantity: suggested, cost: round2(suggested * product.cost) });
      bySupplier[product.supplierId].totalCost = round2(bySupplier[product.supplierId].totalCost + suggested * product.cost);
    }
  }

  res.json({ items: items.sort((a, b) => b.demand7 - a.demand7), orderBySupplier: Object.values(bySupplier) });
});

// ---------- Promoções ----------

function validatePromotion(body) {
  if (!body || !['desconto', 'combo'].includes(body.type)) {
    return 'O tipo precisa ser desconto ou combo.';
  }
  if (body.type === 'desconto') {
    if (!Number.isInteger(body.productId)) return 'O desconto precisa de um produto.';
    if (!isNumber(body.discountPercent) || body.discountPercent <= 0 || body.discountPercent > 100) {
      return 'O desconto precisa ser de 1 a 100%.';
    }
    if (!Number.isInteger(body.minQuantity) || body.minQuantity < 1) {
      return 'A quantidade mínima precisa ser pelo menos 1.';
    }
  }
  if (body.type === 'combo') {
    if (!Array.isArray(body.productIds) || body.productIds.length < 2) {
      return 'O combo precisa de pelo menos 2 produtos.';
    }
    if (!isNumber(body.fixedPrice) || body.fixedPrice <= 0) {
      return 'O preço fechado do combo precisa ser maior que zero.';
    }
  }
  return null;
}

// GET /api/promotions
app.get('/api/promotions', auth, (req, res) => {
  const data = loadData();
  res.json(data.promotions);
});

// POST /api/promotions
app.post('/api/promotions', auth, allow('dono'), (req, res) => {
  const error = validatePromotion(req.body);
  if (error) return res.status(400).json({ error });
  const data = loadData();
  const promotion = {
    id: data.next.promotion++,
    type: req.body.type,
    productId: req.body.productId || null,
    productIds: Array.isArray(req.body.productIds) ? req.body.productIds : [],
    discountPercent: req.body.discountPercent || null,
    minQuantity: req.body.minQuantity || null,
    fixedPrice: req.body.fixedPrice || null,
    active: req.body.active !== false,
    createdAt: new Date().toISOString(),
  };
  data.promotions.push(promotion);
  saveData(data);
  res.status(201).json(promotion);
});

// POST /api/promotions/:id/toggle — liga ou desliga uma promoção
app.post('/api/promotions/:id/toggle', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const promotion = data.promotions.find((p) => p.id === Number(req.params.id));
  if (!promotion) return res.status(404).json({ error: 'Promoção não encontrada.' });
  promotion.active = !promotion.active;
  saveData(data);
  res.json(promotion);
});

// DELETE /api/promotions/:id
app.delete('/api/promotions/:id', auth, allow('dono'), (req, res) => {
  const data = loadData();
  const index = data.promotions.findIndex((p) => p.id === Number(req.params.id));
  if (index === -1) return res.status(404).json({ error: 'Promoção não encontrada.' });
  data.promotions.splice(index, 1);
  saveData(data);
  res.status(204).send();
});

// ---------- WhatsApp (links wa.me com mensagem pronta) ----------
// O envio final é confirmado pela pessoa no WhatsApp — aqui só montamos o link.

function customerPhone(data, customerId) {
  const customer = data.customers.find((c) => c.id === customerId);
  return customer ? customer.phone : '';
}

// GET /api/whatsapp/sale/:id/:action — pedido chegou | entrega confirmada
app.get('/api/whatsapp/sale/:id/:action', auth, (req, res) => {
  const data = loadData();
  const sale = data.sales.find((s) => s.id === Number(req.params.id));
  if (!sale) return res.status(404).json({ error: 'Venda não encontrada.' });
  const action = req.params.action;
  if (!['chegou', 'entrega'].includes(action)) {
    return res.status(400).json({ error: 'A ação precisa ser chegou ou entrega.' });
  }
  const phone = customerPhone(data, sale.customerId);
  if (!phone) return res.status(400).json({ error: 'Essa venda não tem cliente com telefone.' });
  const items = sale.items.map((i) => `${i.quantity}x ${i.name}`).join(', ');
  const message =
    action === 'chegou'
      ? `Olá! Passando para avisar que o seu pedido chegou! (${items} — total R$ ${sale.total.toFixed(2)}). Pode vir retirar ou a gente combina a entrega. Obrigado! — Forkwords`
      : `Olá! Confirmando a entrega do seu pedido (${items} — total R$ ${sale.total.toFixed(2)}). Recebeu tudo certinho? Qualquer coisa é só falar. Obrigado! — Forkwords`;
  res.json({ url: waLink(phone, message), message, phone });
});

// GET /api/whatsapp/finance/:id — cobrança de conta a receber
app.get('/api/whatsapp/finance/:id', auth, (req, res) => {
  const data = loadData();
  const bill = data.finance.find((f) => f.id === Number(req.params.id));
  if (!bill) return res.status(404).json({ error: 'Conta não encontrada.' });
  if (bill.type !== 'receber') {
    return res.status(400).json({ error: 'A cobrança é só para contas a receber.' });
  }
  const phone = customerPhone(data, bill.customerId);
  if (!phone) return res.status(400).json({ error: 'Essa conta não tem cliente com telefone.' });
  const message = `Olá! Passando para lembrar do pagamento de R$ ${bill.amount.toFixed(2)} — ${bill.description}, com vencimento em ${bill.dueDate.split('-').reverse().join('/')}. Qualquer dúvida é só falar. Obrigado! — Forkwords`;
  res.json({ url: waLink(phone, message), message, phone });
});

// GET /api/whatsapp/supplier/:id — pedido de compra ao fornecedor
app.get('/api/whatsapp/supplier/:id', auth, (req, res) => {
  const data = loadData();
  const supplier = data.suppliers.find((s) => s.id === Number(req.params.id));
  if (!supplier) return res.status(404).json({ error: 'Fornecedor não encontrado.' });
  if (!supplier.phone) return res.status(400).json({ error: 'Esse fornecedor não tem telefone.' });
  const productId = Number(req.query.productId);
  const quantity = Number(req.query.quantity) || 1;
  let message = `Olá, ${supplier.name}! Aqui é da Forkwords. Gostaria de fazer um pedido:`;
  if (Number.isInteger(productId)) {
    const product = data.products.find((p) => p.id === productId);
    if (product) message += `\n- ${quantity}x ${product.name}`;
  } else {
    message += '\n(Pedido conforme a sugestão de compra do sistema.)';
  }
  message += '\nPode me confirmar o valor e o prazo? Obrigado!';
  res.json({ url: waLink(supplier.phone, message), message, phone: supplier.phone });
});

// ---------- Painel (resumo) ----------

// GET /api/summary — receita do mês, vendas de hoje, valor em estoque, alertas
app.get('/api/summary', auth, (req, res) => {
  const data = loadData();
  const today = todayStr();
  const month = today.slice(0, 7);

  const activeSales = data.sales.filter((s) => !s.cancelled);
  const monthSales = activeSales.filter((s) => s.createdAt.slice(0, 7) === month);
  const monthRevenue = round2(monthSales.reduce((sum, s) => sum + s.total, 0));
  const todaySales = activeSales.filter((s) => s.createdAt.slice(0, 10) === today);
  const todayRevenue = round2(todaySales.reduce((sum, s) => sum + s.total, 0));
  const stockValue = round2(data.products.reduce((sum, p) => sum + p.cost * p.stock, 0));
  const lowStock = data.products.filter((p) => p.stock <= p.minStock).map(presentProduct);
  const pendingPay = data.finance
    .filter((f) => f.type === 'pagar' && f.status === 'pendente')
    .reduce((sum, f) => sum + f.amount, 0);
  const pendingReceive = data.finance
    .filter((f) => f.type === 'receber' && f.status === 'pendente')
    .reduce((sum, f) => sum + f.amount, 0);

  // Vendas por categoria (mês) e top produtos (mês)
  const byCategory = {};
  const byProduct = {};
  for (const sale of monthSales) {
    for (const item of sale.items) {
      const product = data.products.find((p) => p.id === item.productId);
      const category = product ? product.category : 'Geral';
      byCategory[category] = round2((byCategory[category] || 0) + item.subtotal);
      byProduct[item.name] = (byProduct[item.name] || 0) + item.quantity;
    }
  }
  // Comissão do mês: o dono vê o total da equipe, o vendedor só a dele.
  const monthCommission = round2(
    monthSales
      .filter((sale) => req.user.role === 'dono' || sale.sellerId === req.user.id)
      .reduce((sum, sale) => sum + commissionOf(sale, data.users.find((u) => u.id === sale.sellerId)), 0)
  );
  const topProducts = Object.entries(byProduct)
    .map(([name, quantity]) => ({ name, quantity }))
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, 5);

  res.json({
    monthRevenue,
    todayRevenue,
    todayCount: todaySales.length,
    monthCount: monthSales.length,
    stockValue,
    lowStock,
    pendingPay: round2(pendingPay),
    pendingReceive: round2(pendingReceive),
    projectedBalance: round2(monthRevenue + pendingReceive - pendingPay),
    monthCommission: req.user.role === 'estoquista' ? 0 : monthCommission,
    productsCount: data.products.length,
    customersCount: data.customers.length,
    suppliersCount: data.suppliers.length,
    daily: salesByDay(activeSales, 30),
    byCategory,
    topProducts,
  });
});

app.listen(PORT, () => {
  console.log(`Forkwords rodando em http://localhost:${PORT}`);
});

module.exports = app;

// Painel do Forkwords — consome a API REST em /api

let token = localStorage.getItem('fw-token') || '';
let user = JSON.parse(localStorage.getItem('fw-user') || 'null');
let products = [];
let cart = [];
let editingProductId = null;

const TABS = {
  painel: 'Painel', produtos: 'Produtos', estoque: 'Estoque', vendas: 'Vendas (PDV)',
  clientes: 'Clientes', fornecedores: 'Fornecedores', financeiro: 'Financeiro',
  relatorios: 'Relatórios', alertas: 'Alertas', previsao: 'Previsão IA',
  promocoes: 'Promoções', equipe: 'Equipe',
};

function brl(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function dateBR(iso) {
  if (!iso) return '-';
  return iso.slice(0, 10).split('-').reverse().join('/');
}

async function api(method, route, body) {
  const res = await fetch(route, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-session-token': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { doLogout(); throw new Error('Sessão expirada.'); }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* resposta sem JSON */ }
  if (!res.ok) throw new Error((data && data.error) || `Erro ${res.status}`);
  return data;
}

function showError(msg) {
  const el = document.getElementById('login-error');
  if (el) el.textContent = msg;
}

// ---------- Login ----------

async function init() {
  document.getElementById('today-label').textContent =
    new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  try {
    const setup = await fetch('/api/setup-needed').then((r) => r.json());
    if (setup.needed) {
      showLogin(true);
      return;
    }
  } catch { /* segue para o login */ }
  if (token && user) {
    enterApp();
  } else {
    showLogin(false);
  }
}

function showLogin(isSetup) {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
  document.getElementById('setup-box').classList.toggle('hidden', !isSetup);
  document.getElementById('login-box').classList.toggle('hidden', isSetup);
}

async function doSetup() {
  const name = document.getElementById('setup-name').value.trim();
  const pin = document.getElementById('setup-pin').value.trim();
  try {
    const data = await api('POST', '/api/users/setup', { name, pin });
    saveSession(data);
  } catch (e) { showError(e.message); }
}

async function doLogin() {
  const name = document.getElementById('login-name').value.trim();
  const pin = document.getElementById('login-pin').value.trim();
  try {
    const data = await api('POST', '/api/auth/login', { name, pin });
    saveSession(data);
  } catch (e) { showError(e.message); }
}

function saveSession(data) {
  token = data.token;
  user = data.user;
  localStorage.setItem('fw-token', token);
  localStorage.setItem('fw-user', JSON.stringify(user));
  enterApp();
}

function doLogout() {
  if (token) fetch('/api/auth/logout', { method: 'POST', headers: { 'x-session-token': token } }).catch(() => {});
  token = '';
  user = null;
  localStorage.removeItem('fw-token');
  localStorage.removeItem('fw-user');
  showLogin(false);
}

function enterApp() {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('user-name').textContent = user.name;
  document.getElementById('user-role').textContent =
    user.role === 'dono' ? 'Dono' : user.role === 'vendedor' ? 'Vendedor' : 'Estoquista';
  buildNav();
  showTab('painel');
}

function buildNav() {
  const nav = document.getElementById('nav');
  const mobile = document.getElementById('mobile-nav');
  nav.innerHTML = '';
  mobile.innerHTML = '';
  for (const tab of user.tabs) {
    const b1 = document.createElement('button');
    b1.textContent = TABS[tab];
    b1.dataset.tab = tab;
    b1.onclick = () => showTab(tab);
    nav.appendChild(b1);
    const b2 = b1.cloneNode(true);
    b2.onclick = () => showTab(tab);
    mobile.appendChild(b2);
  }
}

function showTab(tab) {
  document.querySelectorAll('.tab').forEach((el) => el.classList.add('hidden'));
  document.getElementById(`tab-${tab}`).classList.remove('hidden');
  document.getElementById('page-title').textContent = TABS[tab];
  document.querySelectorAll('#nav button, #mobile-nav button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  ({ painel: loadSummary, produtos: loadProducts, estoque: loadStock, vendas: loadSaleScreen,
    clientes: () => loadPeople('customers'), fornecedores: () => loadPeople('suppliers'),
    financeiro: loadFinance, relatorios: loadReports, alertas: loadAlerts,
    previsao: loadForecast, promocoes: loadPromotions, equipe: loadUsers }[tab] || (() => {}))();
}

// ---------- Painel ----------

async function loadSummary() {
  const s = await api('GET', '/api/summary');
  document.getElementById('kpis').innerHTML = `
    <div class="kpi"><div class="label">Receita do mês</div><div class="value purple">${brl(s.monthRevenue)}</div></div>
    <div class="kpi"><div class="label">Vendas de hoje</div><div class="value">${brl(s.todayRevenue)} <span class="muted">(${s.todayCount})</span></div></div>
    <div class="kpi"><div class="label">Valor em estoque</div><div class="value">${brl(s.stockValue)}</div></div>
    <div class="kpi"><div class="label">A pagar (pendente)</div><div class="value red">${brl(s.pendingPay)}</div></div>
    <div class="kpi"><div class="label">A receber (pendente)</div><div class="value green">${brl(s.pendingReceive)}</div></div>
    <div class="kpi"><div class="label">Saldo previsto</div><div class="value ${s.projectedBalance >= 0 ? 'green' : 'red'}">${brl(s.projectedBalance)}</div></div>
    <div class="kpi"><div class="label">${user.role === 'vendedor' ? 'Minha comissão no mês' : 'Comissões do mês'}</div><div class="value purple">${brl(s.monthCommission)}</div></div>`;
  drawChart(s.daily);
  document.getElementById('top-products').innerHTML = s.topProducts.length
    ? s.topProducts.map((p) => `<div class="row-between"><span>${p.name}</span><b>${p.quantity} un.</b></div><div class="bar"><div style="width:${Math.min(100, p.quantity * 10)}%"></div></div>`).join('')
    : '<p class="muted">Sem vendas no mês ainda.</p>';
  document.getElementById('by-category').innerHTML = Object.keys(s.byCategory).length
    ? Object.entries(s.byCategory).map(([c, v]) => `<div class="row-between"><span>${c}</span><b>${brl(v)}</b></div>`).join('')
    : '<p class="muted">Sem vendas no mês ainda.</p>';
  document.getElementById('low-stock-list').innerHTML = s.lowStock.length
    ? s.lowStock.map((p) => `<div class="row-between"><span>${p.name}</span><span class="badge red">${p.stock} / mín. ${p.minStock}</span></div>`).join('')
    : '<p class="muted">Nenhum produto com estoque baixo. 🎉</p>';
}

function drawChart(daily) {
  const canvas = document.getElementById('chart');
  const ctx = canvas.getContext('2d');
  const max = Math.max(...daily.map((d) => d.total), 1);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const w = canvas.width / daily.length;
  daily.forEach((d, i) => {
    const h = (d.total / max) * 170;
    ctx.fillStyle = '#7c3aed';
    ctx.fillRect(i * w + 4, 200 - h, w - 8, h);
    if (i % 5 === 0 || i === daily.length - 1) {
      ctx.fillStyle = '#a89cc4';
      ctx.font = '11px sans-serif';
      ctx.fillText(d.label, i * w + 2, 215);
    }
  });
}

// ---------- Produtos ----------

async function loadProducts() {
  const q = document.getElementById('search-products').value || '';
  products = await api('GET', `/api/products?q=${encodeURIComponent(q)}`);
  const suppliers = await api('GET', '/api/suppliers');
  document.getElementById('product-supplier').innerHTML =
    '<option value="">Fornecedor (opcional)</option>' +
    suppliers.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  document.getElementById('products-body').innerHTML = products.map((p) => `
    <tr>
      <td>${p.name}</td><td>${p.sku || '-'}</td><td>${p.category}</td>
      <td>${brl(p.cost)}</td><td>${brl(p.price)}</td><td>${p.margin}%</td>
      <td>${p.stock <= p.minStock ? `<span class="badge red">${p.stock}</span>` : p.stock}</td>
      <td>
        <button class="btn small" onclick="editProduct(${p.id})">Editar</button>
        <button class="btn small danger" onclick="deleteProduct(${p.id})">Excluir</button>
        <button class="btn small" onclick="printLabel(${p.id})">Etiqueta</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="8" class="muted">Nenhum produto cadastrado.</td></tr>';
}

function formToProduct(form) {
  const fd = new FormData(form);
  const num = (k) => (fd.get(k) === '' || fd.get(k) === null ? null : Number(fd.get(k)));
  return {
    name: fd.get('name'),
    sku: fd.get('sku') || '',
    category: fd.get('category') || 'Geral',
    cost: Number(fd.get('cost')),
    price: Number(fd.get('price')),
    wholesalePrice: num('wholesalePrice'),
    wholesaleMinQty: num('wholesaleMinQty'),
    supplierId: fd.get('supplierId') ? Number(fd.get('supplierId')) : null,
    stock: Number(fd.get('stock')),
    minStock: Number(fd.get('minStock') || 0),
    expiryDate: fd.get('expiryDate') || '',
  };
}

async function saveProduct(e) {
  e.preventDefault();
  const body = formToProduct(e.target);
  try {
    if (editingProductId) {
      await api('PUT', `/api/products/${editingProductId}`, body);
      editingProductId = null;
    } else {
      await api('POST', '/api/products', body);
    }
    e.target.reset();
    loadProducts();
  } catch (err) { alert(err.message); }
}

function editProduct(id) {
  const p = products.find((x) => x.id === id);
  if (!p) return;
  editingProductId = id;
  const form = document.getElementById('form-product');
  for (const [k, v] of Object.entries(p)) {
    if (form[k] !== undefined && v !== null) form[k].value = v;
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function deleteProduct(id) {
  if (!confirm('Excluir este produto?')) return;
  await api('DELETE', `/api/products/${id}`);
  loadProducts();
}

function printLabel(id) {
  const p = products.find((x) => x.id === id);
  if (!p) return;
  const win = window.open('', '_blank', 'width=320,height=240');
  win.document.write(`<pre style="font-family:monospace;text-align:center">
${p.name}
Preço: ${brl(p.price)}${p.wholesalePrice ? `\nAtacado: ${brl(p.wholesalePrice)} (${p.wholesaleMinQty}+ un.)` : ''}
Código: ${p.sku || '-'}
Forkwords</pre>`);
  win.document.close();
  win.print();
}

// ---------- Estoque ----------

async function loadStock() {
  products = await api('GET', '/api/products');
  document.getElementById('adjust-product').innerHTML =
    products.map((p) => `<option value="${p.id}">${p.name} (estoque: ${p.stock})</option>`).join('');
  const movements = await api('GET', '/api/stock/movements');
  document.getElementById('movements-body').innerHTML = movements.map((m) => `
    <tr><td>${dateBR(m.createdAt)}</td><td>${m.productName}</td>
    <td><span class="badge ${m.type === 'entrada' ? 'green' : 'red'}">${m.type}</span></td>
    <td>${m.quantity}</td><td>${m.reason}</td></tr>`).join('') ||
    '<tr><td colspan="5" class="muted">Sem movimentações.</td></tr>';
}

async function adjustStock(e) {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    await api('POST', '/api/stock/adjust', {
      productId: Number(fd.get('productId')),
      type: fd.get('type'),
      quantity: Number(fd.get('quantity')),
      reason: fd.get('reason') || 'Ajuste manual',
    });
    e.target.reset();
    loadStock();
  } catch (err) { alert(err.message); }
}

// ---------- Vendas (PDV) ----------

async function loadSaleScreen() {
  products = await api('GET', '/api/products');
  const customers = await api('GET', '/api/customers');
  document.getElementById('sale-product').innerHTML =
    products.map((p) => `<option value="${p.id}">${p.name} — ${brl(p.price)} (est. ${p.stock})</option>`).join('');
  document.getElementById('sale-customer').innerHTML =
    '<option value="">Cliente (opcional)</option>' +
    customers.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  renderCart();
  loadSalesList();
}

async function findByBarcode() {
  const sku = document.getElementById('barcode-input').value.trim();
  if (!sku) return;
  try {
    const p = await api('GET', `/api/products/barcode/${encodeURIComponent(sku)}`);
    addProductToCart(p.id, 1);
    document.getElementById('barcode-input').value = '';
  } catch (err) { alert(err.message); }
}

function addProductToCart(productId, qty) {
  const p = products.find((x) => x.id === productId);
  if (!p) return;
  const existing = cart.find((i) => i.productId === productId);
  if (existing) existing.quantity += qty;
  else cart.push({ productId, name: p.name, quantity: qty });
  renderCart();
}

function addToCart() {
  const productId = Number(document.getElementById('sale-product').value);
  const qty = Number(document.getElementById('sale-qty').value) || 1;
  addProductToCart(productId, qty);
}

function renderCart() {
  const mode = document.getElementById('sale-mode').value;
  let total = 0;
  document.getElementById('cart').innerHTML = cart.length
    ? cart.map((i, idx) => {
        const p = products.find((x) => x.id === i.productId);
        const unit = p ? (mode === 'atacado' && p.wholesalePrice && i.quantity >= (p.wholesaleMinQty || 1) ? p.wholesalePrice : p.price) : 0;
        total += unit * i.quantity;
        return `<div class="row-between"><span>${i.quantity}x ${i.name}</span><span>${brl(unit * i.quantity)} <button class="btn small danger" onclick="cart.splice(${idx},1);renderCart()">x</button></span></div>`;
      }).join('')
    : '<span class="muted">Carrinho vazio.</span>';
  const discount = Number(document.getElementById('sale-discount').value || 0);
  document.getElementById('cart-total').textContent = `Total: ${brl(Math.max(0, total - discount))}`;
}

function clearCart() { cart = []; renderCart(); }

async function finishSale() {
  if (!cart.length) { alert('Adicione produtos ao carrinho.'); return; }
  const body = {
    items: cart.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    mode: document.getElementById('sale-mode').value,
    customerId: document.getElementById('sale-customer').value ? Number(document.getElementById('sale-customer').value) : null,
    payment: document.getElementById('sale-payment').value,
    discount: Number(document.getElementById('sale-discount').value || 0),
  };
  try {
    const sale = await api('POST', '/api/sales', body);
    clearCart();
    document.getElementById('sale-discount').value = 0;
    alert(`Venda #${sale.id} registrada! Total: ${brl(sale.total)}${sale.commission > 0 ? ` — sua comissão: ${brl(sale.commission)} (${sale.commissionRate}%)` : ''}`);
    printCoupon(sale);
    loadSaleScreen();
  } catch (err) { alert(err.message); }
}

function printCoupon(sale) {
  const win = window.open('', '_blank', 'width=340,height=500');
  const lines = sale.items.map((i) => `${i.quantity}x ${i.name} — ${brl(i.subtotal)}`).join('<br>');
  win.document.write(`<pre style="font-family:monospace;text-align:center">
FORKWORDS
--------------------------
${lines}
--------------------------
Subtotal: ${brl(sale.subtotal)}
Desconto: ${brl(sale.discount)}
TOTAL: ${brl(sale.total)}
Pagamento: ${sale.payment.toUpperCase()}
Venda #${sale.id} — ${dateBR(sale.createdAt)}
Obrigado pela preferência!</pre>`);
  win.document.close();
  win.print();
}

async function loadSalesList() {
  const sales = await api('GET', '/api/sales');
  document.getElementById('sales-list').innerHTML = sales.slice(0, 10).map((s) => `
    <div>
      <div><b>#${s.id}</b> — ${brl(s.total)} <span class="badge ${s.cancelled ? 'red' : 'green'}">${s.cancelled ? 'cancelada' : s.payment}</span>${s.sellerName ? ` <span class="muted">${s.sellerName}</span>` : ''}${!s.cancelled && s.commission > 0 ? ` <span class="badge purple">comissão ${brl(s.commission)}</span>` : ''}<br>
      <span class="muted">${s.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}</span></div>
      <div class="row" style="flex:0">
        ${!s.cancelled ? `<button class="btn small danger" onclick="cancelSale(${s.id})">Cancelar</button>` : ''}
        ${!s.cancelled && s.customerId ? `<button class="btn small" onclick="waSale(${s.id},'chegou')">Pedido chegou</button><button class="btn small" onclick="waSale(${s.id},'entrega')">Confirmar entrega</button>` : ''}
      </div>
    </div>`).join('') || '<p class="muted">Sem vendas ainda.</p>';
}

async function cancelSale(id) {
  if (!confirm('Cancelar esta venda e devolver o estoque?')) return;
  await api('POST', `/api/sales/${id}/cancel`);
  loadSaleScreen();
}

async function waSale(id, action) {
  try {
    const data = await api('GET', `/api/whatsapp/sale/${id}/${action}`);
    window.open(data.url, '_blank');
  } catch (err) { alert(err.message); }
}

// ---------- Clientes e fornecedores ----------

async function loadPeople(kind) {
  const list = await api('GET', `/api/${kind}`);
  const el = document.getElementById(kind === 'customers' ? 'customers-list' : 'suppliers-list');
  el.innerHTML = list.map((p) => `
    <div>
      <div><b>${p.name}</b><br><span class="muted">${p.phone || ''} ${p.email || ''}</span></div>
      <div class="row" style="flex:0">
        ${p.phone ? `<button class="btn small" onclick="window.open('https://wa.me/${p.phone.replace(/\\D/g,'')}','_blank')">WhatsApp</button>` : ''}
        <button class="btn small danger" onclick="deletePerson('${kind}',${p.id})">Excluir</button>
      </div>
    </div>`).join('') || '<p class="muted">Ninguém cadastrado ainda.</p>';
  if (kind === 'customers') {
    const sel = document.getElementById('sale-customer');
    if (sel) sel.innerHTML = '<option value="">Cliente (opcional)</option>' + list.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  }
}

async function savePerson(e, kind) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const body = Object.fromEntries(fd.entries());
  try {
    await api('POST', `/api/${kind}`, body);
    e.target.reset();
    loadPeople(kind);
  } catch (err) { alert(err.message); }
}

async function deletePerson(kind, id) {
  if (!confirm('Excluir este cadastro?')) return;
  await api('DELETE', `/api/${kind}/${id}`);
  loadPeople(kind);
}

// ---------- Financeiro ----------

async function saveBill(e) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const body = {
    type: fd.get('type'),
    description: fd.get('description'),
    amount: Number(fd.get('amount')),
    dueDate: fd.get('dueDate'),
    recurring: fd.get('recurring') === 'on',
  };
  if (fd.get('installments')) body.installments = Number(fd.get('installments'));
  try {
    await api('POST', '/api/finance', body);
    e.target.reset();
    loadFinance();
  } catch (err) { alert(err.message); }
}

async function loadFinance() {
  const status = document.getElementById('finance-filter').value;
  const bills = await api('GET', `/api/finance${status ? `?status=${status}` : ''}`);
  document.getElementById('finance-list').innerHTML = bills.map((b) => `
    <div>
      <div>
        <b>${b.description}</b> ${b.installmentLabel ? `<span class="badge">${b.installmentLabel}</span>` : ''} ${b.recurring ? '<span class="badge purple">todo mês</span>' : ''}<br>
        <span class="muted">${b.type === 'pagar' ? 'A pagar' : 'A receber'} — vence ${dateBR(b.dueDate)}</span>
      </div>
      <div class="row" style="flex:0;align-items:center">
        <b>${brl(b.amount)}</b>
        <span class="badge ${b.status === 'pago' ? 'green' : b.status === 'cancelado' ? 'red' : 'yellow'}">${b.status}</span>
        ${b.status === 'pendente' ? `<button class="btn small primary" onclick="settleBill(${b.id})">Dar baixa</button>` : ''}
        ${b.status === 'pendente' ? `<button class="btn small" onclick="toggleRecurring(${b.id},${!b.recurring})">${b.recurring ? 'Parar repetição' : 'Repetir todo mês'}</button>` : ''}
        ${b.type === 'receber' && b.status === 'pendente' ? `<button class="btn small" onclick="waCharge(${b.id})">Cobrar no WhatsApp</button>` : ''}
        <button class="btn small" onclick="addAttachment(${b.id})">Anexos (${b.attachments.length})</button>
      </div>
    </div>`).join('') || '<p class="muted">Nenhuma conta.</p>';
}

async function settleBill(id) {
  const res = await api('POST', `/api/finance/${id}/settle`);
  if (res.nextBill) alert('Baixa feita! A conta do mês seguinte já foi criada (recorrente).');
  loadFinance();
}

async function toggleRecurring(id, value) {
  await api('POST', `/api/finance/${id}/recurring`, { recurring: value });
  loadFinance();
}

async function addAttachment(id) {
  const name = prompt('Nome do arquivo (ex.: boleto.pdf):');
  if (!name) return;
  const kind = prompt('Tipo: boleto ou comprovante?', 'boleto');
  if (!['boleto', 'comprovante'].includes(kind)) { alert('Tipo inválido.'); return; }
  await api('POST', `/api/finance/${id}/attachments`, { name, kind });
  loadFinance();
}

async function waCharge(id) {
  try {
    const data = await api('GET', `/api/whatsapp/finance/${id}`);
    window.open(data.url, '_blank');
  } catch (err) { alert(err.message); }
}

// ---------- Relatórios ----------

async function loadReports() {
  const days = document.getElementById('report-days').value;
  const r = await api('GET', `/api/reports/sales?days=${days}`);
  document.getElementById('report-kpis').innerHTML = `
    <div class="kpi"><div class="label">Faturamento</div><div class="value purple">${brl(r.total)}</div></div>
    <div class="kpi"><div class="label">Lucro</div><div class="value green">${brl(r.profit)}</div></div>
    <div class="kpi"><div class="label">Vendas</div><div class="value">${r.salesCount}</div></div>
    <div class="kpi"><div class="label">Giro de estoque</div><div class="value">${r.turnover}x</div></div>`;
  document.getElementById('report-profitable').innerHTML = r.mostProfitable.length
    ? r.mostProfitable.map((p) => `<div class="row-between"><span>${p.name} (${p.quantity} un.)</span><b>${brl(p.profit)}</b></div>`).join('')
    : '<p class="muted">Sem vendas no período.</p>';
  document.getElementById('report-abc').innerHTML = r.abc.length
    ? r.abc.map((p) => `<div class="row-between"><span>${p.name}</span><span><span class="badge ${p.class === 'A' ? 'purple' : ''}">${p.class}</span> ${brl(p.revenue)}</span></div>`).join('')
    : '<p class="muted">Sem vendas no período.</p>';
  loadCommissions(days);
}

async function loadCommissions(days) {
  const c = await api('GET', `/api/reports/commissions?days=${days}`);
  document.getElementById('commission-total').textContent =
    `Total a pagar: ${brl(c.totalCommission)} em ${c.salesCount} venda(s)`;
  const max = Math.max(...c.sellers.map((x) => x.commission), 1);
  document.getElementById('report-commissions').innerHTML = c.sellers.length
    ? c.sellers.map((x, i) => `
      <div class="row-between">
        <span>${i + 1}º <b>${x.name}</b> <span class="badge purple">${x.commissionRate}%</span><br>
        <span class="muted">${x.salesCount} venda(s) — faturamento ${brl(x.revenue)} (${x.share}% do período) — ticket médio ${brl(x.avgTicket)}</span></span>
        <b>${brl(x.commission)}</b>
      </div>
      <div class="bar"><div style="width:${Math.round((x.commission / max) * 100)}%"></div></div>`).join('')
    : '<p class="muted">Nenhum vendedor cadastrado. Defina a comissão na aba Equipe.</p>';
}

async function exportCSV() {
  const days = document.getElementById('report-days').value;
  const res = await fetch(`/api/reports/sales.csv?days=${days}`, { headers: { 'x-session-token': token } });
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `forkwords-relatorio-${days}dias.csv`;
  a.click();
}

// ---------- Alertas ----------

async function loadAlerts() {
  const a = await api('GET', '/api/alerts');
  const section = (title, items, render) => `
    <h4>${title} (${items.length})</h4>
    ${items.length ? items.map(render).join('') : '<p class="muted">Nada por aqui. 🎉</p>'}`;
  document.getElementById('alerts-list').innerHTML =
    section('Estoque baixo', a.lowStock, (x) => `<div class="row-between"><span>${x.name}</span><span class="badge red">${x.stock} / mín. ${x.minStock}</span></div>`) +
    section('Produtos parados', a.slow, (x) => `<div class="row-between"><span>${x.name} (${x.stock} un.)</span><span class="muted">${x.reason}</span></div>`) +
    section('Produtos vencendo', a.expiring, (x) => `<div class="row-between"><span>${x.name}</span><span class="badge yellow">vence em ${x.daysLeft} dias</span></div>`) +
    section('Vai acabar (pelo ritmo de vendas)', a.runningOut, (x) => `<div class="row-between"><span>${x.name}</span><span class="badge yellow">~${x.daysLeft} dias de estoque</span></div>`) +
    section('Contas a vencer', a.billsDue, (x) => `<div class="row-between"><span>${x.description}</span><span class="badge ${x.overdue ? 'red' : 'yellow'}">${x.overdue ? 'vencida' : 'vence'} ${dateBR(x.dueDate)} — ${brl(x.amount)}</span></div>`) +
    section('Sugestão de compra', a.purchaseSuggestion, (x) => `<div class="row-between"><span>Comprar <b>${x.suggested}x ${x.name}</b> (${x.supplierName || 'sem fornecedor'})</span><span>${brl(x.estimatedCost)}</span></div>`);
}

// ---------- Previsão ----------

async function loadForecast() {
  const f = await api('GET', '/api/forecast');
  document.getElementById('forecast-list').innerHTML = f.items.length
    ? f.items.map((x) => `
      <div class="row-between">
        <div><b>${x.name}</b><br><span class="muted">média ${x.dailySales}/dia — tendência ${x.trend} — confiança ${x.confidence}</span></div>
        <div style="text-align:right"><b>${x.demand7} un. em 7 dias</b><br><span class="muted">estoque: ${x.stock} — sugerido: ${x.suggested}</span></div>
      </div>`).join('')
    : '<p class="muted">Sem histórico de vendas suficiente para prever. Registre vendas e volte aqui.</p>';
  document.getElementById('forecast-orders').innerHTML = f.orderBySupplier.length
    ? f.orderBySupplier.map((o) => `
      <div>
        <div><b>${o.supplierName}</b> — total estimado ${brl(o.totalCost)}<br>
        <span class="muted">${o.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}</span></div>
        <button class="btn small" onclick="waSupplier(${o.supplierId})">Pedir no WhatsApp</button>
      </div>`).join('')
    : '<p class="muted">Nenhum pedido sugerido no momento.</p>';
}

async function waSupplier(id) {
  try {
    const data = await api('GET', `/api/whatsapp/supplier/${id}`);
    window.open(data.url, '_blank');
  } catch (err) { alert(err.message); }
}

// ---------- Promoções ----------

function togglePromoFields() {
  const type = document.getElementById('promo-type').value;
  const isCombo = type === 'combo';
  document.getElementById('promo-discount').classList.toggle('hidden', isCombo);
  document.getElementById('promo-minqty').classList.toggle('hidden', isCombo);
  document.getElementById('promo-fixed').classList.toggle('hidden', !isCombo);
  document.getElementById('promo-combo').classList.toggle('hidden', !isCombo);
  document.getElementById('promo-product').classList.toggle('hidden', isCombo);
}

async function loadPromotions() {
  products = await api('GET', '/api/products');
  document.getElementById('promo-product').innerHTML =
    products.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  const promos = await api('GET', '/api/promotions');
  const nameOf = (id) => (products.find((p) => p.id === id) || {}).name || `#${id}`;
  document.getElementById('promotions-list').innerHTML = promos.map((p) => `
    <div>
      <div><b>${p.type === 'desconto' ? `${p.discountPercent}% off em ${nameOf(p.productId)} (a partir de ${p.minQuantity} un.)` : `Combo: ${p.productIds.map(nameOf).join(' + ')} por ${brl(p.fixedPrice)}`}</b><br>
      <span class="badge ${p.active ? 'green' : ''}">${p.active ? 'ativa' : 'pausada'}</span></div>
      <div class="row" style="flex:0">
        <button class="btn small" onclick="togglePromotion(${p.id})">${p.active ? 'Pausar' : 'Ativar'}</button>
        <button class="btn small danger" onclick="deletePromotion(${p.id})">Excluir</button>
      </div>
    </div>`).join('') || '<p class="muted">Nenhuma promoção.</p>';
}

async function savePromotion(e) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const type = fd.get('type');
  const body = { type };
  if (type === 'desconto') {
    body.productId = Number(fd.get('productId'));
    body.discountPercent = Number(fd.get('discountPercent'));
    body.minQuantity = Number(fd.get('minQuantity'));
  } else {
    body.productIds = String(fd.get('comboProducts') || '').split(',').map((s) => Number(s.trim())).filter(Number.isInteger);
    body.fixedPrice = Number(fd.get('fixedPrice'));
  }
  try {
    await api('POST', '/api/promotions', body);
    e.target.reset();
    loadPromotions();
  } catch (err) { alert(err.message); }
}

async function togglePromotion(id) {
  await api('POST', `/api/promotions/${id}/toggle`);
  loadPromotions();
}

async function deletePromotion(id) {
  if (!confirm('Excluir esta promoção?')) return;
  await api('DELETE', `/api/promotions/${id}`);
  loadPromotions();
}

// ---------- Equipe ----------

async function saveUser(e) {
  e.preventDefault();
  const fd = new FormData(e.target);
  const body = Object.fromEntries(fd.entries());
  body.commissionRate = body.commissionRate === '' ? 0 : Number(body.commissionRate);
  try {
    await api('POST', '/api/users', body);
    e.target.reset();
    loadUsers();
  } catch (err) { alert(err.message); }
}

async function loadUsers() {
  const users = await api('GET', '/api/users');
  document.getElementById('users-list').innerHTML = users.map((u) => `
    <div>
      <div><b>${u.name}</b> ${u.commissionRate > 0 ? `<span class="badge purple">comissão ${u.commissionRate}%</span>` : '<span class="badge">sem comissão</span>'}<br><span class="muted">${u.role === 'dono' ? 'Dono — acesso total' : u.role === 'vendedor' ? 'Vendedor — vendas e clientes' : 'Estoquista — produtos, estoque, alertas e previsão'}</span></div>
      <div class="row" style="flex:0">
        <button class="btn small" onclick="editCommission(${u.id}, ${u.commissionRate || 0})">Comissão</button>
        ${u.id !== user.id ? `<button class="btn small danger" onclick="deleteUser(${u.id})">Remover</button>` : '<span class="badge purple">você</span>'}
      </div>
    </div>`).join('');
}

async function editCommission(id, current) {
  const value = prompt('Comissão sobre cada venda, em % (0 a 100). Vale para as próximas vendas:', current);
  if (value === null) return;
  try {
    await api('PUT', `/api/users/${id}/commission`, { commissionRate: Number(String(value).replace(',', '.')) });
    loadUsers();
  } catch (err) { alert(err.message); }
}

async function deleteUser(id) {
  if (!confirm('Remover este usuário?')) return;
  try {
    await api('DELETE', `/api/users/${id}`);
    loadUsers();
  } catch (err) { alert(err.message); }
}

init();

// Script opcional de exemplo — cadastra alguns produtos de demonstração.
// Uso: npm run seed
// O Forkwords já começa vazio; rode isso só se quiser ver o painel com dados.

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'data.json');
const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));

if (data.products.length > 0) {
  console.log('O banco já tem produtos. Nada foi adicionado.');
  process.exit(0);
}

function addProduct(p) {
  p.id = data.next.product++;
  data.products.push(p);
}

const supplier = {
  id: data.next.supplier++,
  name: 'Distribuidora Exemplo',
  phone: '48999990000',
  email: 'contato@distribuidoraexemplo.com.br',
  createdAt: new Date().toISOString(),
};
data.suppliers.push(supplier);

addProduct({
  name: 'Camiseta Básica Preta',
  sku: '7890001',
  category: 'Vestuário',
  cost: 18,
  price: 49.9,
  wholesalePrice: 39.9,
  wholesaleMinQty: 10,
  supplierId: supplier.id,
  stock: 50,
  minStock: 10,
  expiryDate: '',
  createdAt: new Date().toISOString(),
});

addProduct({
  name: 'Caneca Personalizada',
  sku: '7890002',
  category: 'Papelaria',
  cost: 12,
  price: 29.9,
  wholesalePrice: 24.9,
  wholesaleMinQty: 10,
  supplierId: supplier.id,
  stock: 30,
  minStock: 5,
  expiryDate: '',
  createdAt: new Date().toISOString(),
});

fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
console.log('Exemplos cadastrados: 2 produtos e 1 fornecedor.');

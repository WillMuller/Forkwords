# 🟣 Forkwords

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat&logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-000000?style=flat&logo=express&logoColor=white)
![Testes](https://img.shields.io/badge/testes-24%20passando-brightgreen?style=flat)

Sistema completo de gestão e estoque para pequenas empresas, em português e pensado para o celular.

API REST em **Node.js + Express**, com painel web em tema roxo e preto, produtos, vendas (PDV), estoque, clientes, fornecedores, financeiro, relatórios, alertas inteligentes, previsão de demanda, promoções, controle de usuários e comissão de vendedores. Os dados ficam salvos em `data.json` — sem banco de dados externo.

## O que faz

- **Painel** — receita do mês, vendas de hoje, valor em estoque, contas a pagar e a receber, saldo previsto, gráfico de vendas dos últimos 30 dias, vendas por categoria e produtos mais vendidos
- **Produtos** — cadastro com SKU/código de barras, categoria, custo, preço, margem calculada, preço de atacado, fornecedor, estoque, estoque mínimo e validade
- **Estoque** — saldos com alerta de mínimo, ajuste manual de entrada/saída e histórico completo de movimentações
- **Vendas (PDV)** — busca por código de barras, modo varejo/atacado, desconto, cliente, Dinheiro, Pix, Cartão ou Boleto (o boleto gera a conta a receber sozinho); o estoque baixa automaticamente e o cancelamento devolve os itens
- **Clientes e fornecedores** — cadastro completo com telefone para contato no WhatsApp
- **Financeiro** — contas a pagar e a receber, vencimentos, baixas, saldo previsto, contas recorrentes (repete todo mês sozinha), parcelamento em 2 a 24 vezes e anexos de boleto e comprovante
- **Relatórios** — vendas por período (7/30/90 dias), produtos mais lucrativos, giro de estoque e curva ABC, com exportação em CSV (abre no Excel)
- **Alertas inteligentes** — produtos parados, vencendo, acabando pelo ritmo de vendas, contas a vencer e sugestão de compra com fornecedor
- **Previsão de demanda** — previsão dos próximos 7 dias por produto, com tendência, confiança e pedido de compra sugerido agrupado por fornecedor
- **Promoções** — desconto por quantidade, combos com preço fechado e preço de atacado, aplicados sozinhos na venda
- **Equipe** — login com PIN e perfis: dono (acesso total), vendedor (vendas e clientes) e estoquista (produtos, estoque, alertas e previsão)
- **Comissão de vendedores** — percentual por vendedor sobre o total de cada venda (já com desconto), gravado na venda na hora em que ela acontece; mudar a taxa vale só para as próximas vendas e venda cancelada não gera comissão. O relatório mostra o ranking da equipe (vendas, faturamento, ticket médio, participação e comissão a pagar) e o painel traz o total de comissões do mês
- **WhatsApp** — links prontos para avisar que o pedido chegou, confirmar entrega, cobrar conta a receber e pedir compra ao fornecedor

## Como rodar

```bash
npm install
npm start
```

Abra http://localhost:3000 no navegador.

No primeiro acesso, crie a conta do dono (nome + PIN). Depois dá para cadastrar vendedores e estoquistas na aba **Equipe**.

Para ver o painel com dados de exemplo:

```bash
npm run seed
```

## Endpoints da API

### Autenticação e equipe

| Método | Rota | O que faz |
|--------|------|-----------|
| GET | `/api/health` | Verificação de saúde da API (sem login, para monitoramento) |
| GET | `/api/setup-needed` | Diz se ainda falta criar a conta do dono |
| POST | `/api/users/setup` | Cria a conta do dono (só no primeiro acesso) |
| POST | `/api/auth/login` | Entra com nome + PIN e devolve a sessão |
| POST | `/api/auth/logout` | Encerra a sessão |
| GET | `/api/users` | Lista a equipe (só o dono) |
| POST | `/api/users` | Cadastra vendedor ou estoquista (só o dono) |
| PUT | `/api/users/:id/commission` | Define a comissão (%) do vendedor (só o dono) |
| DELETE | `/api/users/:id` | Remove um usuário (só o dono) |

### Produtos e estoque

| Método | Rota | O que faz |
|--------|------|-----------|
| GET | `/api/products?q=...` | Lista os produtos (com busca) |
| GET | `/api/products/barcode/:sku` | Busca por código de barras (PDV) |
| GET | `/api/products/:id` | Busca um produto |
| POST | `/api/products` | Cadastra um produto |
| PUT | `/api/products/:id` | Atualiza um produto |
| DELETE | `/api/products/:id` | Remove um produto |
| GET | `/api/stock` | Saldos com alerta de mínimo |
| GET | `/api/stock/movements` | Histórico de movimentações |
| POST | `/api/stock/adjust` | Entrada ou saída manual de estoque |

### Vendas, clientes e fornecedores

| Método | Rota | O que faz |
|--------|------|-----------|
| GET | `/api/sales` | Lista as vendas |
| GET | `/api/sales/:id` | Busca uma venda |
| POST | `/api/sales` | Registra uma venda e baixa o estoque |
| POST | `/api/sales/:id/cancel` | Cancela uma venda e devolve o estoque |
| GET | `/api/customers` | Lista os clientes |
| POST | `/api/customers` | Cadastra um cliente |
| PUT | `/api/customers/:id` | Atualiza um cliente |
| DELETE | `/api/customers/:id` | Remove um cliente |
| GET | `/api/suppliers` | Lista os fornecedores |
| POST | `/api/suppliers` | Cadastra um fornecedor |
| PUT | `/api/suppliers/:id` | Atualiza um fornecedor |
| DELETE | `/api/suppliers/:id` | Remove um fornecedor |

### Financeiro

| Método | Rota | O que faz |
|--------|------|-----------|
| GET | `/api/finance?type=&status=` | Lista as contas (com filtros) |
| GET | `/api/finance/:id` | Busca uma conta |
| POST | `/api/finance` | Lança uma conta (com parcelamento opcional) |
| POST | `/api/finance/:id/settle` | Dá baixa; recorrente gera a do mês seguinte |
| POST | `/api/finance/:id/recurring` | Liga ou desliga a repetição mensal |
| POST | `/api/finance/:id/cancel` | Cancela uma conta pendente |
| POST | `/api/finance/:id/attachments` | Registra um anexo (boleto ou comprovante) |
| DELETE | `/api/finance/:id/attachments/:index` | Remove um anexo |

### Relatórios, alertas, previsão e promoções

| Método | Rota | O que faz |
|--------|------|-----------|
| GET | `/api/reports/sales?days=7\|30\|90` | Vendas do período, lucro, giro e curva ABC |
| GET | `/api/reports/sales.csv?days=30` | Exporta o relatório em CSV |
| GET | `/api/reports/commissions?days=7\|30\|90` | Comissão por vendedor: ranking, faturamento, ticket médio e total a pagar (dono vê a equipe; vendedor, só a dele) |
| GET | `/api/alerts` | Parados, vencendo, acabando, contas e sugestão de compra |
| GET | `/api/forecast` | Demanda dos próximos 7 dias e pedido por fornecedor |
| GET | `/api/promotions` | Lista as promoções |
| POST | `/api/promotions` | Cria desconto por quantidade ou combo |
| POST | `/api/promotions/:id/toggle` | Liga ou desliga uma promoção |
| DELETE | `/api/promotions/:id` | Remove uma promoção |
| GET | `/api/summary` | Resumo do painel: KPIs, gráfico e top produtos |

### WhatsApp

| Método | Rota | O que faz |
|--------|------|-----------|
| GET | `/api/whatsapp/sale/:id/chegou` | Link para avisar que o pedido chegou |
| GET | `/api/whatsapp/sale/:id/entrega` | Link para confirmar a entrega |
| GET | `/api/whatsapp/finance/:id` | Link de cobrança de conta a receber |
| GET | `/api/whatsapp/supplier/:id` | Link de pedido de compra ao fornecedor |

Os links abrem o WhatsApp com a mensagem pronta — o envio é confirmado pela pessoa no WhatsApp.

## Testes

```bash
npm test
```

São 24 testes automatizados com o test runner do próprio Node, subindo o servidor numa porta de teste com dados temporários: health check sem login, setup e login do dono, permissões por perfil, cadastro e busca por código de barras, venda no varejo e no atacado com baixa de estoque, combo com preço fechado, cancelamento com devolução, boleto gerando conta a receber, parcelamento, conta recorrente, anexos, relatório e CSV, alertas, previsão, resumo do painel, links de WhatsApp e comissão de vendedores (taxa gravada na venda, mudança de taxa só para as próximas, cancelamento fora do relatório e permissão por perfil).

### Exemplo — cadastrar um produto

```bash
curl -X POST http://localhost:3000/api/products \
  -H "Content-Type: application/json" \
  -H "x-session-token: SEU_TOKEN" \
  -d '{"name":"Camiseta Básica Preta","sku":"7890001","category":"Vestuário","cost":18,"price":49.9,"wholesalePrice":39.9,"wholesaleMinQty":10,"stock":50,"minStock":10}'
```

### Exemplo — registrar uma venda

```bash
curl -X POST http://localhost:3000/api/sales \
  -H "Content-Type: application/json" \
  -H "x-session-token: SEU_TOKEN" \
  -d '{"items":[{"productId":1,"quantity":2}],"mode":"varejo","payment":"pix"}'
```

## Estrutura do projeto

```
forkwords-code/
├── server.js          # API REST (Express) — toda a regra de negócio
├── server.test.js     # 24 testes automatizados (node:test)
├── seed.js            # Dados de exemplo (opcional)
├── data.json          # Dados da empresa (começa vazio)
├── package.json
└── public/
    ├── index.html     # Painel (login, abas, PDV)
    ├── style.css      # Tema roxo e preto
    └── app.js         # Lógica do painel (consome a API)
```

## Autor

Willian Muller — [@WillMuller](https://github.com/WillMuller)

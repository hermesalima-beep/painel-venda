# painel-venda

Painel estático (GitHub Pages) com dados no Supabase. Abas: Vendas, Resultado Líquido e Financeiro.

## Estrutura
- `index.html`: login, Vendas e Resultado.
- `financeiro/api.js`: chamadas ao banco. `extrato.js`: leitura de extratos. `tela.js` e `estilo.css`: interface.
- `supabase/migrations/`: tabelas e regras do Financeiro. O navegador só chama funções `fin_*`, que validam login e dados.
- `supabase/testes/` e `financeiro/testes/`: testes com dados fictícios.

## Rodar na sua máquina
Pré-requisito: Python 3 (servidor local) e Node 22 (testes).
1. `git clone https://github.com/hermesalima-beep/painel-venda && cd painel-venda`
2. `python3 -m http.server 8080`
3. Abra http://localhost:8080 e entre com seu login. Atenção: usa o banco real.

Testes: `node --test financeiro/testes/*.js`. O teste do banco (`supabase/testes/fin_nucleo.sql`) roda em um Postgres separado, nunca no real.

## Acesso ao Financeiro
As vendas do PDV ficam em um controle à parte e só entram no saldo quando aprovadas, dia a dia, em Vendas PDV. No dinheiro, vendido menos lançado vai para a conta Caixa, que recomeça todo dia da abertura registrada no PDV (com correção manual).

Só quem está em `public.fin_acesso` vê a aba; `pode_editar` libera lançamentos.

Este repositório é público: não coloque aqui saldos, nomes, senhas nem extratos.

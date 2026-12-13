# Organizador de Projetos

App de Mac em Electron (HTML, CSS e JavaScript puros, sem framework nem etapa de build) para projetos, cronograma, reuniões e horas.
O uso está no `README.md` e o histórico em `NOVIDADES.md`. Aqui fica o que é fácil de esquecer e caro de errar.

**O repositório é público.** Não coloque aqui nem no código dados pessoais, de clientes, backups ou prints com dados reais.

## Regras de trabalho

- **Publicar só com autorização explícita para aquela versão.** Concluir e testar não autoriza commit, push nem release. Pergunte e espere.
- Função nova e grande de interface: mostrar um mockup antes de escrever o código.
- Interface, comentários, commits e novidades em português simples. Nomes de funções e variáveis em inglês, como já está.
- Testar antes de dizer que está pronto, e dizer o que não foi testado.
- O nome do app não muda (decisão tomada). Não há issues nem pull requests: o trabalho vai direto na `main`.

## Ambiente

O Node e o `gh` podem não estar no PATH: `export PATH="$HOME/.local/node/bin:$HOME/.local/bin:$PATH"`

## Arquitetura

| Arquivo | Papel |
|---|---|
| `main.js` | janela, barra de menus, timer, gravação, bases, lembretes, PDF, atualização, lado do app no conector |
| `preload.js` | única ponte entre interface e sistema (`window.api`) |
| `src/app.js` | telas e janelas; `ACTIONS` (cliques, por `data-action`) e `BINDS` (campos, por `data-bind`) |
| `src/tasks.js` | `TaskTree`: subtarefas, dependências, cálculo dos grupos |
| `src/gantt.js`, `src/dayview.js`, `src/calendar.js` | cronograma, visão Horas, calendário |
| `src/util.js` | `U`: datas, textos, markdown |
| `assistant/` | conector MCP para o Claude |

- Os arquivos de `src/` são scripts globais carregados em ordem pelo `index.html`, não módulos. A CSP proíbe script embutido no HTML.
- A interface guarda o estado em `S`. Para alterar: mude `S` e chame `commit()` (recalcula tarefas, salva e redesenha).
- Todo texto vindo dos dados passa por `U.esc()` antes de virar HTML.
- O timer pertence ao `main.js`; o `state:set` da interface nunca o sobrescreve.

## Dados

- Uma base por arquivo JSON: `organizador-dados.json` (base `principal`, nome mantido desde a 1.0) e `organizador-dados-<id>.json`. A lista fica em `organizador-bases.json`, e as cópias em `backups/` ou `backups/<id>/`.
- A pasta padrão é `~/Library/Application Support/Organizador de Projetos`; pode ser outra (iCloud, pendrive), em `config.json → dataDir`.
- Coleções: `projects`, `tasks`, `meetings`, `notes`, `timeEntries`, mais `timer`, `profile` e `tagMeta`. Campo novo precisa ser opcional: bases antigas continuam abrindo.
- Datas são `AAAA-MM-DD` no fuso local (nunca `toISOString()` para um dia); registros de horas usam ISO completo.
- Tarefa com subtarefas tem datas, progresso e conclusão calculados (`rollup`). Entrega (`type: 'entrega'`) tem `end` igual a `start`.
- Uma dependente pode começar no mesmo dia em que a anterior termina.
- Reunião com `logHours` gera um registro de horas ligado por `entryId`/`meetingId`, mantido por `syncMeetingEntries()`.
- Gravação atômica (`.tmp` + rename). Gravações da interface levam o id da base, para uma atrasada não cair em outra.

## Conector do Claude (`assistant/`)

- `tools.js`: ações e validação (tudo ou nada). `mcp.js`: servidor MCP por stdin/stdout, sem dependências. `link.js`: soquete local com o app aberto. `bases.js`: arquivos, também usado pelo `main.js`.
- O Claude abre o `mcp.js` com o executável do app e `ELECTRON_RUN_AS_NODE=1`. Com o app aberto, o pedido vai pelo soquete; fechado, altera o arquivo direto. Testar os dois modos.
- O `main.js` pede à janela que salve antes, aplica e manda só os itens alterados (`assistant:changed`). A interface junta por id, mantendo os objetos, para não perder uma edição aberta.
- Limites que devem continuar: desligado por padrão, só bases liberadas, nada de excluir, e só corrige horas com `byAssistant`. No `mcp.js`, stdout é só do protocolo; log vai para stderr.
- Depois de atualizar o app, é preciso fechar o Claude com ⌘Q e abrir de novo. Com o conector em uso, o Finder pode não conseguir trocar o app pelo `.dmg`; a atualização por dentro do app funciona.

## Testes

`npx electron scripts/smoke.js` passa pelas telas com dados de exemplo; precisa terminar com `ERRORS []`.

Para testar uma função, escreva um script que define as variáveis abaixo, dá `require` no `main.js` e controla a janela com `executeJavaScript`.
Rode com `npx electron <script>` e sempre com um tempo limite que encerra o app.

- `ORGANIZADOR_USER_DATA=<pasta temporária>`: **obrigatória**. Sem ela (inclusive com `npm start`), o app usa os dados reais.
- `ORGANIZADOR_NO_UPDATE=1`: não consulta o GitHub.
- `ORGANIZADOR_CLAUDE_CONFIG=<arquivo>`: não mexe na configuração real do Claude.
- `ORGANIZADOR_UPDATE_TEST=<json>` e `ORGANIZADOR_UPDATE_TARGET=<.app>`: simulam uma atualização.

Cuidados: esperar cerca de 1 s após abrir, para `S` carregar; encerrar processos de teste pelo PID, nunca pelo nome (o app real pode estar aberto);
apagar apps empacotados de teste, que aparecem no Spotlight; não extrair o `app.asar` na pasta do projeto, porque sobrescreve o `package.json`.

## Publicar

1. `npm version patch --no-git-tag-version` (`minor` para novidade grande)
2. Seção `## x.y.z` no topo de `NOVIDADES.md`: esse texto aparece no aviso de atualização
3. Commit `Versão x.y.z: resumo` e push na `main`
4. `npm run release`, que exige tudo salvo e enviado
5. Conferir a release: precisa ter `.dmg`, `.zip` e `atualizacao.json`

- O app lê `atualizacao.json` da última release e usa a API do GitHub só como reserva, porque ela aceita 60 consultas por hora por IP (erro 403).
- Sem o `.zip` com o SHA-256, a atualização por dentro do app não funciona.
- O app tem só assinatura ad-hoc, sem conta paga da Apple, e `hardenedRuntime` precisa ficar desligado, senão ele não abre. Quem instala pelo `.dmg` libera em Privacidade e Segurança; a atualização por dentro não pede isso.
- Não mudar `appId`, `productName` nem `updates.repo`: quebram a atualização ou mudam a pasta de dados de quem já instalou.

## Em aberto

- O macOS às vezes pede acesso a "dispositivos em redes locais". O app não precisa disso; a suspeita são recursos de descoberta do Chromium, ainda não investigados.

Ao terminar um trabalho que mude algo descrito aqui, atualize este arquivo. Novidades de cada versão vão em `NOVIDADES.md`, não aqui.

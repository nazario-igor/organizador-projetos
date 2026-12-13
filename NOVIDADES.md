# Novidades do Organizador de Projetos

Cada versão tem uma seção `## x.y.z`. O texto dela aparece no aviso de atualização do app.

## 1.4.2

- **Verificar atualizações** não depende mais do limite de consultas do GitHub (o erro "GitHub respondeu 403"). Se o limite for atingido mesmo assim, o aviso diz a partir de que horas tentar

## 1.4.1

**Conector do Claude: arquivar e lançar horas.**

- O Claude pode **arquivar** (e desarquivar) projetos e **lançar horas** já trabalhadas, uma ou várias de uma vez
- Ele recusa horário futuro e avisa quando o período coincide com outro registro ou com o timer ligado
- Ele só corrige as horas que ele mesmo lançou. As suas, as do timer e as de reuniões continuam só com você, e nada é excluído

## 1.4.0

**Conector para o Claude.**

- Em **Ajustes → Assistente (Claude)**, dá para ligar um conector que deixa o Claude consultar e preencher projetos, briefing, tarefas, entregas, reuniões e anotações quando você pede
- Vem **desligado**, e você escolhe quais bases ele acessa. Ele não exclui nada nem altera horas registradas
- Funciona só neste Mac, sem abrir nada na rede. Antes de uma alteração, o app guarda uma cópia da base em **backups**

## 1.3.7

**Tarefas decorrentes de reuniões.**

- **＋ ao lado da reunião** (no cronograma e na visão Horas): cria uma tarefa que saiu dela, já no dia seguinte e como subtarefa da tarefa ligada à reunião
- **Pauta vira tarefa:** na janela da reunião, cada item "- [ ]" pendente tem o botão **→ tarefa**, e há **Criar tarefas dos itens pendentes**; o item fica marcado na pauta para não duplicar
- **Ligação nos dois lados:** a reunião lista as tarefas decorrentes (e quais já estão feitas); a tarefa mostra a **Origem** e abre a reunião com um clique; o cartão da reunião e o PDF também mostram

## 1.3.6

- **Painel:** a tarefa concluída hoje continua no lugar, riscada, até o fim do dia; some só no dia seguinte (e desmarcar volta ao normal)

## 1.3.5

- **3 níveis de zoom em cada formato** (Horas, Dias, Semanas e Meses): ⌘ + rolagem passa por 12 degraus, do mais detalhado ao mais amplo
- Na visão **Horas**, os níveis mais próximos alargam as horas (dá para rolar para os lados), mantendo no lugar o horário sob o mouse
- O botão do formato ativo mostra o nível em pontinhos; clicar num formato mantém o nível que você deixou nele

## 1.3.4

**Reuniões como linhas do cronograma.**

- Cada reunião é uma linha do Gantt: a ligada a uma tarefa ou subtarefa fica logo abaixo dela; as sem tarefa entram entre as tarefas, pela data
- O nome da reunião na lista abre a reunião, e a barra ocupa a parte do dia correspondente ao horário
- **Arraste** a barra para mudar o dia (o horário se mantém) e **puxe as pontas** para ajustar o horário, de 15 em 15 min
- Botão **◷** ao lado do ＋ de cada tarefa ou entrega: cria uma reunião já ligada a ela
- **Zoom com ⌘ + rolagem** (ou pinça no trackpad) no cronograma do projeto e no geral: alterna em degraus entre Horas, Dias, Semanas e Meses, mantendo no lugar o dia que está sob o mouse (de Dias para Horas, abre esse dia)
- **Segure espaço e arraste** para mover o cronograma para os lados (e para cima e para baixo)

## 1.3.3

- Botão **◷ Reunião** no cronograma do projeto (zooms Dias, Semanas e Meses), no topo e no fim da lista

## 1.3.2

**Reuniões no cronograma e ligadas a tarefas.**

- Na janela da reunião, o campo **Ligada a** liga a reunião a uma tarefa, subtarefa ou entrega do projeto
- No **cronograma (Gantt)**, cada reunião aparece como ◷ na linha da tarefa ligada, no dia dela; as sem tarefa ficam numa linha "Reuniões sem tarefa". Clique no ◷ para abrir
- Se o grupo estiver recolhido, a reunião da subtarefa aparece na linha do grupo
- No **Cronograma geral**, as reuniões aparecem na linha de cada projeto
- A janela da tarefa lista as reuniões dela e tem **＋ Reunião para esta tarefa**
- Na visão **Horas**, a reunião aparece logo abaixo da tarefa ligada; no cartão da reunião e no PDF aparece a tarefa (↳)

## 1.3.1

O **zoom Horas** ficou com a mesma praticidade do cronograma por dias.

- A lista da esquerda é a mesma do Gantt: **concluir** pela caixa, **grupos e subtarefas** (abrir e fechar), prioridade, tags, link e **＋ para criar subtarefa** já no dia mostrado
- **＋ Tarefa, ＋ Entrega e ＋ Reunião** no fim da lista, já no dia mostrado
- A barra do grupo vai do primeiro ao último horário das subtarefas
- Numa linha **sem horário**, clique no espaço vazio para marcar 1 hora ou arraste para desenhar o horário; para tirar o horário, solte a barra no cabeçalho
- No **Cronograma geral**, as tarefas do dia ficam agrupadas por projeto (dá para recolher cada um)

## 1.3.0

**Reuniões** nos projetos e **zoom Horas** no cronograma para organizar o dia.

- **Zoom Horas** no cronograma do projeto e no **Cronograma geral**: um dia por vez, com ‹ Hoje › para navegar e o intervalo de horas ajustável
- Tarefas ganham **horário opcional** (início e fim). Em tarefas de vários dias, o horário se repete em cada dia
- Arraste as barras para mudar o horário (de 15 em 15 min) e puxe as bordas para mudar a duração
- A faixa **☀ Dia todo** mostra as tarefas do dia sem horário: arraste para a linha do tempo para dar um horário, ou de volta para tirar
- As reuniões e as dependências aparecem no dia; a seta fica vermelha se uma tarefa começa antes da anterior terminar
- O painel mostra o horário (ex.: "hoje 13:00–16:00") e ordena as tarefas de hoje pelo horário

- Nova aba **Reuniões** em cada projeto: data, horário, assunto, link da chamada (Meet, Zoom, Teams…), local, participantes e pauta
- Botão **Entrar** abre a chamada direto
- **Lembrete** antes de começar (5, 10, 15, 30 min ou 1 h), clicando nele você já entra na chamada; a próxima reunião do dia aparece no menu do ícone
- **Lançar as horas**: quando a reunião termina, o tempo entra sozinho nas horas do projeto (agrupado como "Reuniões")
- As reuniões aparecem no **Painel** (de hoje e próximas), no **Calendário** (◷) e no **PDF** do projeto
- **Dependências no mesmo dia:** uma tarefa pode começar no mesmo dia em que a anterior termina (antes, era empurrada para o dia seguinte)

## 1.2.2

**Ajustes** reúne tudo de configuração, e a pasta de dados pode ficar num **pendrive ou HD externo**.

- "Dados e backup" virou **⚙︎ Ajustes** (também com **⌘,**), com seções: Dados e backup, Bases de dados, Pasta de dados e Atualizações
- **Mover para outra pasta** leva todas as bases e os backups (a pasta anterior não é apagada); dá para **voltar para a pasta padrão**
- **Disco externo desconectado:** ao abrir, o app avisa e espera você conectar. Se desconectar com o app aberto, as alterações ficam guardadas, aparece um aviso na barra lateral, e o app salva sozinho quando o disco voltar
- **Atualizações:** mostra a data da última verificação e dá para desligar a busca automática

## 1.2.1

Primeira versão entregue pela **atualização dentro do app**.

- **Dados e backup → Ver novidades** abre a página com o que mudou na versão instalada

## 1.2.0

**Atualização dentro do app** e **várias bases de dados**.

- **Atualizar e reiniciar:** a partir desta versão, o app baixa a versão nova, confere o arquivo, se substitui e abre de novo sozinho. Não precisa mais baixar o instalador nem liberar em Privacidade e Segurança
- O app procura atualização logo ao abrir e, se estiver sem internet, tenta de novo quando a conexão voltar
- **Bases de dados separadas** (por exemplo, **Teste** e **Meus projetos**), cada uma com projetos, tarefas, horas, tags e perfil próprios. Troque pelo seletor no topo da barra lateral ou pelo ícone na barra de menus
- Seus dados atuais viram a primeira base, sem mudar nada no arquivo

*Esta é a última vez que a instalação é manual: baixe, feche o app e substitua em Aplicativos.*

## 1.1.0

**Várias bases de dados**, com troca rápida.

- Tenha bases separadas (por exemplo, **Teste** e **Meus projetos**), cada uma com projetos, tarefas, horas, tags e perfil próprios
- Troque pelo **seletor no topo da barra lateral** ou pelo **ícone na barra de menus**
- Crie, renomeie, duplique e exclua bases (excluir manda o arquivo para o Lixo)
- Ao criar uma base, dá para copiar o seu perfil (logo, contatos e cor)
- Seus dados atuais viram a primeira base, sem mudar nada no arquivo. Renomeie à vontade
- Ao trocar com o timer ligado, ele pausa e as horas ficam na base em que foram gravadas
- Cada base tem os próprios backups diários, e a pasta sincronizada (iCloud) leva todas as bases

## 1.0.1

Correções e mais segurança para os seus dados.

- **Horas não se perdem mais** se o app fechar de repente com o timer ligado: ao reabrir, ele salva o tempo até o último minuto registrado e avisa
- **Arquivo de dados danificado** (ex.: sincronização interrompida): o app restaura sozinho o backup mais recente e avisa
- **Sair logo depois de editar** (⌘Q) e **exportar backup** agora sempre incluem as últimas alterações
- **Links para programas ou scripts** no Mac não são mais executados: o app só mostra o arquivo no Finder
- **Painel:** o filtro de projeto é desfeito quando o projeto é arquivado (antes as listas ficavam vazias); o número de tarefas atrasadas não muda mais com os filtros
- Registros de horas com menos de 30 segundos (Rec e Pausar sem querer) são descartados; os curtos aparecem como "<1min"
- Desmarcar uma tarefa concluída volta o progresso anterior
- Formulários: Enter não dispara o botão principal quando outro botão está selecionado, e a ação não roda duas vezes
- O aviso de atualização explica como liberar o app em **Privacidade e Segurança**

## 1.0.0

Primeira versão instalável.

- **Projetos** com cronograma (Gantt), subtarefas, dependências e entregas
- **Cronograma geral** com todos os projetos
- **Calendário** de tarefas, entregas e horas
- **Anotações** e **briefing** por projeto
- **Contador de horas** (Rec / Pausar) com ícone na barra de menus
- **Tags**, prioridades e **Foco de hoje** no painel
- **Links** para pastas do Drive e arquivos
- **Relatórios em PDF** por projeto ou geral, com o seu **perfil** (logo, contatos e cor)
- Tema **claro e escuro**
- **Aviso de atualização** quando houver versão nova

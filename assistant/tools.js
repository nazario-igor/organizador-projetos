// Ações que o assistente (Claude) pode fazer nos dados. Cada ação valida tudo antes: ou grava por inteiro, ou não muda nada.
// Não há ação de excluir. Nas horas, o assistente só acrescenta registros e corrige os que ele mesmo lançou (byAssistant).
const fs = require('fs');
const path = require('path');

// Reaproveita as regras da interface (datas, subtarefas e dependências): os arquivos do src são scripts de navegador.
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const { U, TaskTree } = new Function(`${src('util.js')}\n${src('tasks.js')}\nreturn { U, TaskTree };`)();

class ToolError extends Error {}
const fail = (msg) => { throw new ToolError(msg); };

const BRIEFING = {
  cliente: 'Cliente e contato', resumo: 'Resumo do projeto', objetivos: 'Objetivos', publico: 'Público-alvo', entregaveis: 'Entregáveis',
  prazos: 'Prazos e marcos', orcamento: 'Orçamento', tom: 'Tom, estilo e identidade', referencias: 'Referências e inspirações',
  restricoes: 'Restrições e observações', aprovacao: 'Responsável pela aprovação',
};
const REMINDERS = [0, 5, 10, 15, 30, 60];

// ---------- Validação ----------
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
function text(v, label, { max = 300, required = false } = {}) {
  if (v === null || v === undefined) v = '';
  if (typeof v !== 'string') fail(`${label}: precisa ser um texto.`);
  if (max <= 300) v = v.replace(/\s+/g, ' ');
  v = v.trim();
  if (required && !v) fail(`${label}: é obrigatório.`);
  if (v.length > max) fail(`${label}: passa de ${max} caracteres.`);
  return v;
}
const LONG = { max: 100000 };
function date(v, label) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || U.toKey(U.fromKey(v)) !== v) fail(`${label}: use uma data válida no formato AAAA-MM-DD (recebi ${JSON.stringify(v)}).`);
  return v;
}
function time(v, label) {
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) fail(`${label}: use um horário válido no formato HH:MM (recebi ${JSON.stringify(v)}).`);
  return v;
}
function oneOf(v, list, label) { if (!list.includes(v)) fail(`${label}: use ${list.join(', ')}.`); return v; }
function bool(v, label) { if (typeof v !== 'boolean') fail(`${label}: use true ou false.`); return v; }
function list(v, label) { if (!Array.isArray(v)) fail(`${label}: precisa ser uma lista.`); return v; }
function webLink(v, label) {
  const url = text(v, label, { max: 2000, required: true });
  if (!/^https?:\/\/[^\s]+$/i.test(url)) fail(`${label}: use um endereço que comece com http:// ou https://.`);
  return url;
}
const plusHour = (t) => { const m = Math.min(1439, +t.slice(0, 2) * 60 + +t.slice(3) + 60); return `${U.pad(Math.floor(m / 60))}:${U.pad(m % 60)}`; };
const same = (a, b) => String(a || '').trim().toLocaleLowerCase('pt-BR') === String(b || '').trim().toLocaleLowerCase('pt-BR');

// ---------- Consultas ----------
function findProject(S, ref) {
  const s = text(ref, 'projeto', { required: true });
  const byId = S.projects.find((p) => p.id === s);
  if (byId) return byId;
  const found = S.projects.filter((p) => same(p.name, s));
  if (found.length === 1) return found[0];
  if (found.length > 1) fail(`Há mais de um projeto chamado "${s}". Use o id: ${found.map((p) => p.id).join(', ')}.`);
  return fail(`Não encontrei o projeto "${s}". Projetos desta base: ${S.projects.filter((p) => !p.archived).map((p) => `${p.name} (${p.id})`).join('; ') || 'nenhum'}.`);
}
const byId = (arr, id, what) => arr.find((x) => x.id === id) || fail(`Não encontrei ${what} com o id ${JSON.stringify(id)}.`);
const projName = (S, id) => (S.projects.find((p) => p.id === id) || {}).name;
const live = (S) => new Set(S.projects.filter((p) => !p.archived && p.status !== 'concluido').map((p) => p.id));
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && !v.length)));

const showTask = (S, t) => compact({
  id: t.id, titulo: t.title, tipo: t.type, inicio: t.start, fim: TaskTree.endOf(t), hora_inicio: t.timeStart, hora_fim: t.timeEnd,
  progresso: t.progress || 0, concluida: t.done, concluida_em: t.doneAt, prioridade: t.priority, tags: t.tags, observacoes: t.notes,
  links: (t.links || []).map((l) => compact({ url: l.url, nome: l.label })),
  tarefa_mae: t.parentId, grupo: TaskTree.hasChildren(S.tasks, t.id), depende_de: t.deps, reuniao_origem: t.fromMeeting,
});
const showMeeting = (m) => compact({
  id: m.id, titulo: m.title, data: m.date, hora_inicio: m.start, hora_fim: m.end, link: m.link, local: m.location, participantes: m.participants,
  pauta: m.notes, lembrete_min: m.remind, lancar_horas: m.logHours, tarefa_ligada: m.taskId,
});
const showProject = (S, p) => {
  const ts = S.tasks.filter((t) => t.projectId === p.id && !TaskTree.hasChildren(S.tasks, t.id));
  const today = U.todayKey();
  return {
    ...compact({ id: p.id, nome: p.name, cliente: p.client, status: p.status, arquivado: p.archived }),
    tarefas: ts.length, concluidas: ts.filter((t) => t.done).length, atrasadas: ts.filter((t) => !t.done && TaskTree.endOf(t) < today).length,
  };
};
const ms = (e) => Math.max(0, new Date(e.end) - new Date(e.start));

// ---------- Alterações ----------
function taskLinks(v) {
  return list(v, 'links').map((l) => {
    const o = typeof l === 'string' ? { url: l } : (l || {});
    return { id: U.uid(), url: webLink(o.url, 'links'), label: text(o.nome, 'nome do link') };
  });
}
const cleanTags = (v) => [...new Set(list(v, 'tags').map((x) => text(x, 'tags', { max: 60, required: true })))];

function setDone(t, done) {
  if (done === !!t.done) return;
  t.done = done;
  if (done) { t.prevProgress = t.progress || 0; t.progress = 100; t.doneAt = U.todayKey(); } else { t.progress = t.prevProgress ?? 0; delete t.doneAt; }
}

// Aplica os campos recebidos numa tarefa (nova ou existente). "group": tem subtarefas, então datas e progresso são calculados.
function applyTask(S, t, a, { group = false } = {}) {
  const label = `"${t.title || a.titulo || ''}"`;
  if (has(a, 'titulo')) t.title = text(a.titulo, 'titulo', { required: true });
  if (group) {
    const bad = ['tipo', 'inicio', 'fim', 'hora_inicio', 'hora_fim', 'progresso'].filter((k) => has(a, k));
    if (bad.length) fail(`${label} tem subtarefas: ${bad.join(', ')} é calculado a partir delas. Altere as subtarefas.`);
  } else {
    if (has(a, 'tipo')) t.type = oneOf(a.tipo, ['tarefa', 'entrega'], 'tipo');
    const span = t.start && t.end ? U.diffDays(t.start, t.end) : 0;
    if (has(a, 'inicio')) t.start = date(a.inicio, 'inicio');
    if (has(a, 'fim')) t.end = date(a.fim, 'fim');
    else if (has(a, 'inicio')) t.end = U.addDays(t.start, span); // só o início mudou: mantém a duração
    if (t.type === 'entrega') t.end = t.start;
    if (t.end < t.start) fail(`${label}: o fim (${t.end}) é antes do início (${t.start}).`);
    if (has(a, 'hora_inicio')) {
      if (a.hora_inicio === null || a.hora_inicio === '') { delete t.timeStart; delete t.timeEnd; } else t.timeStart = time(a.hora_inicio, 'hora_inicio');
    }
    if (has(a, 'hora_fim') && a.hora_fim) {
      if (t.type === 'entrega') fail(`${label}: entrega tem só hora_inicio.`);
      if (!t.timeStart) fail(`${label}: informe também hora_inicio.`);
      t.timeEnd = time(a.hora_fim, 'hora_fim');
      if (t.timeEnd <= t.timeStart) fail(`${label}: hora_fim precisa ser depois de hora_inicio.`);
    }
    if (t.type === 'entrega') delete t.timeEnd;
    else if (t.timeStart && (!t.timeEnd || t.timeEnd <= t.timeStart)) t.timeEnd = plusHour(t.timeStart);
    if (has(a, 'progresso')) {
      if (typeof a.progresso !== 'number' || a.progresso < 0 || a.progresso > 100) fail('progresso: use um número de 0 a 100.');
      if (t.done && a.concluida !== false) fail(`${label} está concluída: para mudar o progresso, envie também concluida: false.`);
      if (t.done) setDone(t, false);
      t.progress = Math.round(a.progresso);
    }
  }
  if (has(a, 'concluida')) {
    const done = bool(a.concluida, 'concluida');
    for (const x of group ? TaskTree.descendants(S.tasks, t.id).filter((y) => !TaskTree.hasChildren(S.tasks, y.id)) : [t]) setDone(x, done);
  }
  if (has(a, 'prioridade')) t.priority = a.prioridade === null || a.prioridade === '' ? null : oneOf(a.prioridade, ['alta', 'media', 'baixa'], 'prioridade');
  if (has(a, 'tags')) t.tags = cleanTags(a.tags);
  if (has(a, 'observacoes')) t.notes = text(a.observacoes, 'observacoes', LONG);
  if (has(a, 'links')) t.links = taskLinks(a.links);
}
function setParent(S, t, parentId) {
  if (!parentId) { t.parentId = null; return; }
  const p = byId(S.tasks, parentId, 'a tarefa-mãe');
  if (p.projectId !== t.projectId) fail(`"${t.title}": a tarefa-mãe precisa ser do mesmo projeto.`);
  if (p.type === 'entrega') fail(`"${p.title}" é uma entrega e não pode ter subtarefas.`);
  if (p.id === t.id || TaskTree.descendants(S.tasks, t.id).some((x) => x.id === p.id)) fail(`"${t.title}" não pode ser subtarefa dela mesma.`);
  t.parentId = p.id;
}
function setDeps(S, t, ids) {
  t.deps = [];
  for (const id of [...new Set(list(ids, 'depende_de'))]) {
    const why = TaskTree.linkProblem(S.tasks, id, t.id);
    if (why) fail(`"${t.title}" não pode depender de ${JSON.stringify(id)}: ${why}`);
    t.deps.push(id);
  }
}
// Depois de mexer nas tarefas: recalcula os grupos e empurra as dependentes, como na tela.
function reschedule(S, projectId, autoSchedule, touched) {
  const tasks = S.tasks.filter((t) => t.projectId === projectId);
  const before = new Map(tasks.map((t) => [t.id, `${t.start}|${t.end}`]));
  TaskTree.normalize(tasks);
  if (autoSchedule) TaskTree.schedule(tasks); else TaskTree.rollup(tasks);
  return tasks.filter((t) => !touched.has(t.id) && before.get(t.id) !== `${t.start}|${t.end}`).map((t) => ({ id: t.id, titulo: t.title, inicio: t.start, fim: TaskTree.endOf(t) }));
}

function applyMeeting(S, m, a) {
  if (has(a, 'titulo')) m.title = text(a.titulo, 'titulo', { required: true });
  if (has(a, 'data')) m.date = date(a.data, 'data');
  if (has(a, 'hora_inicio')) {
    const start = time(a.hora_inicio, 'hora_inicio');
    if (m.start && m.end && !has(a, 'hora_fim')) { // mantém a duração
      const min = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
      const e = (min(start) + ((min(m.end) - min(m.start) + 1440) % 1440)) % 1440;
      m.end = `${U.pad(Math.floor(e / 60))}:${U.pad(e % 60)}`;
    }
    m.start = start;
  }
  if (has(a, 'hora_fim')) m.end = time(a.hora_fim, 'hora_fim');
  if (!m.end) m.end = plusHour(m.start);
  if (has(a, 'link')) m.link = a.link ? webLink(a.link, 'link') : '';
  if (has(a, 'local')) m.location = text(a.local, 'local');
  if (has(a, 'participantes')) m.participants = text(a.participantes, 'participantes', { max: 1000 });
  if (has(a, 'pauta')) m.notes = text(a.pauta, 'pauta', LONG);
  if (has(a, 'lembrete_min')) m.remind = oneOf(a.lembrete_min, REMINDERS, 'lembrete_min');
  if (has(a, 'lancar_horas')) m.logHours = bool(a.lancar_horas, 'lancar_horas');
  if (has(a, 'tarefa_ligada')) {
    if (!a.tarefa_ligada) m.taskId = null;
    else {
      const t = byId(S.tasks, a.tarefa_ligada, 'a tarefa ligada');
      if (t.projectId !== m.projectId) fail('tarefa_ligada: precisa ser do mesmo projeto da reunião.');
      m.taskId = t.id;
    }
  }
}
function applyProject(p, a) {
  if (has(a, 'nome')) p.name = text(a.nome, 'nome', { required: true });
  if (has(a, 'cliente')) p.client = text(a.cliente, 'cliente');
  if (has(a, 'status')) p.status = oneOf(a.status, ['ativo', 'pausado', 'concluido'], 'status');
  if (has(a, 'cor')) p.color = oneOf(a.cor, U.CORES, 'cor');
  if (has(a, 'briefing')) {
    if (!a.briefing || typeof a.briefing !== 'object' || Array.isArray(a.briefing)) fail('briefing: envie os campos a preencher.');
    p.briefing ||= {};
    for (const [k, v] of Object.entries(a.briefing)) {
      if (!BRIEFING[k]) fail(`briefing: não existe o campo "${k}". Campos: ${Object.keys(BRIEFING).join(', ')}.`);
      p.briefing[k] = text(v, `briefing.${k}`, LONG);
    }
  }
}

// ---------- Horas ----------
const showEntry = (S, e) => compact({
  id: e.id, projeto: projName(S, e.projectId), tarefa: (S.tasks.find((t) => t.id === e.taskId) || {}).title, descricao: e.description,
  data: U.toKey(new Date(e.start)), hora_inicio: U.fmtTime(e.start), hora_fim: U.fmtTime(e.end), horas: Math.round(ms(e) / 36000) / 100, lancado_pelo_assistente: !!e.byAssistant,
});
function applyEntry(S, e, a) {
  if (has(a, 'projeto')) { const p = findProject(S, a.projeto); if (e.projectId !== p.id) { e.projectId = p.id; e.taskId = null; } }
  if (has(a, 'tarefa')) {
    if (!a.tarefa) e.taskId = null;
    else {
      const t = byId(S.tasks, a.tarefa, 'a tarefa');
      if (t.projectId !== e.projectId) fail('tarefa: precisa ser do mesmo projeto do registro.');
      e.taskId = t.id;
    }
  }
  if (has(a, 'descricao')) e.description = text(a.descricao, 'descricao', { max: 1000 }).replace(/\s+/g, ' ');
  if (['data', 'hora_inicio', 'hora_fim'].some((k) => has(a, k))) {
    const day = has(a, 'data') ? date(a.data, 'data') : U.toKey(new Date(e.start));
    const from = has(a, 'hora_inicio') ? time(a.hora_inicio, 'hora_inicio') : U.fmtTime(e.start);
    const to = has(a, 'hora_fim') ? time(a.hora_fim, 'hora_fim') : U.fmtTime(e.end);
    if (from === to) fail('hora_fim: precisa ser diferente de hora_inicio.');
    const s = new Date(`${day}T${from}:00`), f = new Date(`${to < from ? U.addDays(day, 1) : day}T${to}:00`); // passou da meia-noite
    if (f > new Date()) fail(`${day} ${from}–${to}: só dá para lançar horas que já passaram.`);
    e.start = s.toISOString(); e.end = f.toISOString();
  }
}
// Evita contar o mesmo período duas vezes (inclusive com o timer ligado), a não ser que a pessoa confirme.
function checkOverlap(S, entries, allow) {
  if (allow) return;
  const others = [...S.timeEntries];
  if (S.timer.running && S.timer.startedAt) others.push({ id: 'timer', projectId: S.timer.projectId, description: 'timer ligado agora', start: S.timer.startedAt, end: new Date().toISOString() });
  for (const e of entries) {
    const hit = others.find((x) => x.id !== e.id && new Date(x.start) < new Date(e.end) && new Date(x.end) > new Date(e.start));
    if (hit) {
      const show = (x) => `${U.fmtDate(U.toKey(new Date(x.start)))} ${U.fmtTime(x.start)}–${U.fmtTime(x.end)}`;
      fail(`${show(e)} coincide com outro registro (${show(hit)}, ${projName(S, hit.projectId) || 'sem projeto'}${hit.description ? `: ${hit.description}` : ''}). Confirme com a pessoa; se for isso mesmo, envie permitir_sobreposicao: true.`);
    }
  }
}

// ---------- Descrição das ações ----------
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const nullable = (description, extra = {}) => ({ type: ['string', 'null'], description, ...extra });
const BASE = str('Nome ou id da base de dados. Sem este campo, usa a base aberta no app (ou a única liberada).');
const PROJECT = str('Nome ou id do projeto.');
const schema = (properties, required = []) => ({ type: 'object', properties: { ...properties, base: BASE }, required, additionalProperties: false });
const TASK_FIELDS = {
  titulo: str('Título curto, começando pelo verbo quando for uma ação.'),
  tipo: str('"tarefa" tem início e fim; "entrega" é um marco em um dia só.', { enum: ['tarefa', 'entrega'] }),
  inicio: str('Data de início, AAAA-MM-DD.'),
  fim: str('Data de fim, AAAA-MM-DD. Sem ela, termina no mesmo dia (ou mantém a duração, ao editar).'),
  hora_inicio: nullable('Horário, HH:MM. Em tarefa de vários dias, vale para cada dia. null tira o horário.'),
  hora_fim: nullable('HH:MM. Sem ela, dura 1 hora.'),
  prioridade: { type: ['string', 'null'], enum: ['alta', 'media', 'baixa', null] },
  progresso: { type: 'number', minimum: 0, maximum: 100 },
  concluida: { type: 'boolean' },
  tags: { type: 'array', items: { type: 'string' }, description: 'Lista completa de tags (ao editar, substitui a anterior).' },
  observacoes: str('Texto livre (ao editar, substitui o anterior).'),
  links: { type: 'array', description: 'Links da web (ao editar, substitui a lista).', items: { type: 'object', properties: { url: { type: 'string' }, nome: { type: 'string' } }, required: ['url'], additionalProperties: false } },
};
const MEETING_FIELDS = {
  titulo: str('Assunto da reunião.'), data: str('AAAA-MM-DD.'), hora_inicio: str('HH:MM.'), hora_fim: str('HH:MM. Sem ela, dura 1 hora.'),
  link: str('Link da chamada (http ou https).'), local: str('Local.'), participantes: str('Nomes separados por vírgula.'),
  pauta: str('Pauta, decisões e próximos passos, em Markdown simples. Itens "- [ ] texto" podem virar tarefa no app. Ao editar, substitui o texto anterior.'),
  lembrete_min: { type: 'number', enum: REMINDERS, description: 'Minutos antes; 0 = sem lembrete.' },
  lancar_horas: { type: 'boolean', description: 'Lança as horas da reunião no projeto quando ela terminar. Só ligue se a pessoa pedir.' },
  tarefa_ligada: nullable('Id da tarefa ou entrega a que a reunião se refere. null desliga.'),
};
const PROJECT_FIELDS = {
  nome: str('Nome do projeto.'), cliente: str('Cliente.'), status: str('Situação.', { enum: ['ativo', 'pausado', 'concluido'] }),
  cor: str('Cor do projeto.', { enum: U.CORES }),
  briefing: { type: 'object', description: 'Campos do briefing a preencher; os que não forem enviados ficam como estão.', additionalProperties: false, properties: Object.fromEntries(Object.entries(BRIEFING).map(([k, l]) => [k, str(l)])) },
};

const ENTRY_FIELDS = {
  tarefa: nullable('Id da tarefa em que a pessoa trabalhou. null = só no projeto.'), descricao: str('O que foi feito.'),
  data: str('AAAA-MM-DD.'), hora_inicio: str('HH:MM.'), hora_fim: str('HH:MM. Se for antes do início, entende que passou da meia-noite.'),
};
const OVERLAP = { type: 'boolean', description: 'Aceita um período que coincide com outro registro. Só use depois de a pessoa confirmar.' };

// read: só consulta. run(S, args, opts) altera S (que é uma cópia) e devolve a resposta.
const TOOLS = {
  listar_bases: { read: true, title: 'Listar bases', description: 'Lista as bases de dados que a pessoa liberou para o assistente e diz qual está aberta no app.', schema: { type: 'object', properties: {}, additionalProperties: false } },
  listar_projetos: {
    read: true, title: 'Listar projetos', description: 'Lista os projetos com cliente, situação e contagem de tarefas (total, concluídas, atrasadas).',
    schema: schema({ incluir_arquivados: { type: 'boolean' } }),
    run: (S, a) => ({ projetos: S.projects.filter((p) => a.incluir_arquivados || !p.archived).map((p) => showProject(S, p)) }),
  },
  ver_projeto: {
    read: true, title: 'Ver projeto', description: 'Mostra um projeto por inteiro: briefing, tarefas (a subtarefa traz tarefa_mae), reuniões e a lista de anotações. Use antes de criar ou editar itens, para pegar os ids e não duplicar.',
    schema: schema({ projeto: PROJECT }, ['projeto']),
    run: (S, a) => {
      const p = findProject(S, a.projeto);
      return {
        projeto: showProject(S, p), briefing: compact(p.briefing || {}),
        tarefas: TaskTree.ordered(S.tasks.filter((t) => t.projectId === p.id)).map(({ t }) => showTask(S, t)),
        reunioes: S.meetings.filter((m) => m.projectId === p.id).sort((x, y) => `${x.date}${x.start}`.localeCompare(`${y.date}${y.start}`)).map(showMeeting),
        anotacoes: S.notes.filter((n) => n.projectId === p.id).map((n) => ({ id: n.id, titulo: n.title, atualizada_em: n.updatedAt })),
      };
    },
  },
  ver_agenda: {
    read: true, title: 'Ver agenda', description: 'Tarefas, entregas e reuniões de um período (projetos ativos e pausados), mais as tarefas atrasadas. Sem datas, mostra os próximos 7 dias.',
    schema: schema({ de: str('AAAA-MM-DD. Padrão: hoje.'), ate: str('AAAA-MM-DD. Padrão: 6 dias depois.'), projeto: PROJECT }),
    run: (S, a) => {
      const today = U.todayKey();
      const from = has(a, 'de') ? date(a.de, 'de') : today;
      const to = has(a, 'ate') ? date(a.ate, 'ate') : U.addDays(from, 6);
      if (to < from) fail('ate: precisa ser igual ou depois de "de".');
      const ids = has(a, 'projeto') ? new Set([findProject(S, a.projeto).id]) : live(S);
      const ts = S.tasks.filter((t) => ids.has(t.projectId) && !TaskTree.hasChildren(S.tasks, t.id));
      const show = (t) => ({ projeto: projName(S, t.projectId), ...showTask(S, t) });
      const order = (x, y) => x.start.localeCompare(y.start) || (x.timeStart || '').localeCompare(y.timeStart || '');
      return {
        hoje: today, de: from, ate: to,
        atrasadas: ts.filter((t) => !t.done && TaskTree.endOf(t) < today).sort(order).map(show),
        tarefas: ts.filter((t) => t.start <= to && TaskTree.endOf(t) >= from && !(!t.done && TaskTree.endOf(t) < today)).sort(order).map(show),
        reunioes: S.meetings.filter((m) => ids.has(m.projectId) && m.date >= from && m.date <= to).sort((x, y) => `${x.date}${x.start}`.localeCompare(`${y.date}${y.start}`)).map((m) => ({ projeto: projName(S, m.projectId), ...showMeeting(m) })),
      };
    },
  },
  ver_horas: {
    read: true, title: 'Ver horas', description: 'Soma as horas trabalhadas num período, por projeto e por tarefa. Com detalhar, lista também cada registro.',
    schema: schema({ de: str('AAAA-MM-DD'), ate: str('AAAA-MM-DD'), projeto: PROJECT, detalhar: { type: 'boolean' } }, ['de', 'ate']),
    run: (S, a) => {
      const from = date(a.de, 'de'), to = date(a.ate, 'ate');
      const pid = has(a, 'projeto') ? findProject(S, a.projeto).id : null;
      const es = S.timeEntries.filter((e) => { const k = U.toKey(new Date(e.start)); return k >= from && k <= to && (!pid || e.projectId === pid); });
      const sum = (l) => Math.round(l.reduce((n, e) => n + ms(e), 0) / 36000) / 100;
      const group = (l, f) => Object.values(l.reduce((o, e) => { const k = f(e) || ''; (o[k] ||= []).push(e); return o; }, {}));
      return {
        de: from, ate: to, total_horas: sum(es),
        projetos: group(es, (e) => e.projectId).map((l) => ({
          projeto: projName(S, l[0].projectId) || '(projeto excluído)', horas: sum(l),
          tarefas: group(l, (e) => e.taskId).map((g) => ({ tarefa: (S.tasks.find((t) => t.id === g[0].taskId) || {}).title || '(sem tarefa)', horas: sum(g) })),
        })),
        ...(a.detalhar ? { registros: es.sort((x, y) => x.start.localeCompare(y.start)).map((e) => showEntry(S, e)) } : {}),
      };
    },
  },
  ler_anotacao: {
    read: true, title: 'Ler anotação', description: 'Mostra o texto completo de uma anotação.',
    schema: schema({ id: str('Id da anotação.') }, ['id']),
    run: (S, a) => { const n = byId(S.notes, a.id, 'a anotação'); return { id: n.id, projeto: projName(S, n.projectId), titulo: n.title, texto: n.body, atualizada_em: n.updatedAt }; },
  },
  buscar: {
    read: true, title: 'Buscar', description: 'Procura um texto em projetos, briefing, tarefas, reuniões e anotações. Devolve os ids (até 50 resultados).',
    schema: schema({ texto: str('O que procurar.') }, ['texto']),
    run: (S, a) => {
      const fold = (x) => String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const q = fold(text(a.texto, 'texto', { required: true }));
      const hit = (...f) => f.some((x) => fold(x).includes(q));
      const out = [
        ...S.projects.filter((p) => hit(p.name, p.client, ...Object.values(p.briefing || {}))).map((p) => ({ item: 'projeto', id: p.id, titulo: p.name })),
        ...S.tasks.filter((t) => hit(t.title, t.notes, ...(t.tags || []))).map((t) => ({ item: t.type, id: t.id, titulo: t.title, projeto: projName(S, t.projectId), inicio: t.start, concluida: !!t.done })),
        ...S.meetings.filter((m) => hit(m.title, m.notes, m.participants)).map((m) => ({ item: 'reuniao', id: m.id, titulo: m.title, projeto: projName(S, m.projectId), data: m.date })),
        ...S.notes.filter((n) => hit(n.title, n.body)).map((n) => ({ item: 'anotacao', id: n.id, titulo: n.title, projeto: projName(S, n.projectId) })),
      ];
      return { total: out.length, resultados: out.slice(0, 50) };
    },
  },
  criar_projeto: {
    title: 'Criar projeto', description: 'Cria um projeto, já com o briefing se houver informações.',
    schema: schema(PROJECT_FIELDS, ['nome']),
    run: (S, a) => {
      if (S.projects.some((p) => same(p.name, a.nome))) fail(`Já existe um projeto chamado "${a.nome}". Use editar_projeto ou outro nome.`);
      const p = { id: U.uid(), createdAt: new Date().toISOString(), briefing: {}, name: '', client: '', color: U.CORES[S.projects.length % U.CORES.length], status: 'ativo' };
      applyProject(p, a);
      S.projects.push(p);
      return { criado: showProject(S, p) };
    },
  },
  editar_projeto: {
    title: 'Editar projeto', description: 'Altera nome, cliente, situação, cor ou campos do briefing. Só muda os campos enviados; cada campo do briefing enviado substitui o texto anterior.',
    schema: schema({ projeto: PROJECT, ...PROJECT_FIELDS }, ['projeto']),
    run: (S, a) => { const p = findProject(S, a.projeto); applyProject(p, a); return { alterado: showProject(S, p), briefing: compact(p.briefing || {}) }; },
  },
  arquivar_projeto: {
    title: 'Arquivar projeto', description: 'Arquiva um projeto: ele sai das telas do dia a dia, sem perder nada. Com arquivar: false, traz de volta.',
    schema: schema({ projeto: PROJECT, arquivar: { type: 'boolean', description: 'true arquiva (padrão); false desarquiva.' } }, ['projeto']),
    run: (S, a) => {
      const p = findProject(S, a.projeto);
      const on = has(a, 'arquivar') ? bool(a.arquivar, 'arquivar') : true;
      if (on && S.timer.running && S.timer.projectId === p.id) fail(`O timer está ligado em "${p.name}". A pessoa precisa pausar no app antes de arquivar.`);
      if (on && !p.archived) { p.archived = true; p.archivedAt = new Date().toISOString(); }
      if (!on) { delete p.archived; delete p.archivedAt; }
      return { alterado: showProject(S, p) };
    },
  },
  lancar_horas: {
    title: 'Lançar horas', description: 'Registra horas já trabalhadas num projeto, uma ou várias de uma vez. Use só períodos que a pessoa informou ou confirmou: não estime. Recusa horário futuro e período que coincide com outro registro.',
    schema: schema({
      projeto: PROJECT,
      registros: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['data', 'hora_inicio', 'hora_fim'], properties: ENTRY_FIELDS } },
      permitir_sobreposicao: OVERLAP,
    }, ['projeto', 'registros']),
    run: (S, a) => {
      const p = findProject(S, a.projeto);
      const items = list(a.registros, 'registros');
      if (!items.length || items.length > 100) fail('registros: envie de 1 a 100 itens.');
      const made = items.map((x) => {
        if (!x || typeof x !== 'object') fail('registros: cada item precisa ser um objeto.');
        checkKeys(x, TOOLS.lancar_horas.schema.properties.registros.items, 'registros');
        const e = { id: U.uid(), projectId: p.id, taskId: null, description: '', byAssistant: true };
        applyEntry(S, e, x);
        return e;
      });
      S.timeEntries.push(...made);
      checkOverlap(S, made, a.permitir_sobreposicao === true);
      return { projeto: p.name, total_horas: Math.round(made.reduce((n, e) => n + ms(e), 0) / 36000) / 100, lancadas: made.map((e) => showEntry(S, e)) };
    },
  },
  corrigir_horas: {
    title: 'Corrigir horas', description: 'Corrige um registro lançado pelo próprio assistente (pegue o id em ver_horas com detalhar). Os registros feitos pela pessoa, pelo timer ou por reunião só mudam no app.',
    schema: schema({ id: str('Id do registro.'), projeto: PROJECT, ...ENTRY_FIELDS, permitir_sobreposicao: OVERLAP }, ['id']),
    run: (S, a) => {
      const e = byId(S.timeEntries, a.id, 'o registro de horas');
      if (!e.byAssistant) fail('Este registro não foi lançado pelo assistente. A pessoa pode alterá-lo no app, na tela Horas.');
      const was = `${e.start}|${e.end}`;
      applyEntry(S, e, a);
      if (was !== `${e.start}|${e.end}`) checkOverlap(S, [e], a.permitir_sobreposicao === true);
      return { alterado: showEntry(S, e) };
    },
  },
  criar_tarefas: {
    title: 'Criar tarefas', description: 'Cria uma ou várias tarefas, subtarefas e entregas num projeto, de uma vez. Para ligar itens criados juntos, dê um "ref" a cada um e use-o em tarefa_mae ou depende_de. Tarefa com subtarefas tem datas e progresso calculados. Quem depende de outra é empurrada para não começar antes de ela terminar.',
    schema: schema({
      projeto: PROJECT,
      tarefas: {
        type: 'array', minItems: 1, maxItems: 100,
        items: {
          type: 'object', additionalProperties: false, required: ['titulo', 'inicio'],
          properties: {
            ref: str('Apelido temporário, só para esta chamada.'), ...TASK_FIELDS,
            tarefa_mae: nullable('Id (ou ref) da tarefa-mãe.'),
            depende_de: { type: 'array', items: { type: 'string' }, description: 'Ids (ou refs) das tarefas que precisam terminar antes.' },
            reuniao_origem: str('Id da reunião de que esta tarefa saiu.'),
          },
        },
      },
    }, ['projeto', 'tarefas']),
    run: (S, a, o) => {
      const p = findProject(S, a.projeto);
      const items = list(a.tarefas, 'tarefas');
      if (!items.length || items.length > 100) fail('tarefas: envie de 1 a 100 itens.');
      const refs = new Map();
      const made = items.map((x) => {
        if (!x || typeof x !== 'object') fail('tarefas: cada item precisa ser um objeto.');
        checkKeys(x, TOOLS.criar_tarefas.schema.properties.tarefas.items, 'tarefas');
        const t = { id: U.uid(), createdAt: new Date().toISOString(), projectId: p.id, parentId: null, deps: [], type: 'tarefa', title: '', progress: 0, done: false, notes: '', priority: null, tags: [], links: [] };
        applyTask(S, t, x);
        if (x.ref) { if (refs.has(x.ref)) fail(`ref repetido: "${x.ref}".`); refs.set(x.ref, t.id); }
        if (x.reuniao_origem) {
          if (byId(S.meetings, x.reuniao_origem, 'a reunião de origem').projectId !== p.id) fail('reuniao_origem: precisa ser do mesmo projeto.');
          t.fromMeeting = x.reuniao_origem;
        }
        return t;
      });
      S.tasks.push(...made);
      const real = (id) => refs.get(id) || id;
      items.forEach((x, i) => { if (x.tarefa_mae) setParent(S, made[i], real(x.tarefa_mae)); });
      TaskTree.rollup(S.tasks.filter((t) => t.projectId === p.id));
      items.forEach((x, i) => { if (has(x, 'depende_de')) setDeps(S, made[i], list(x.depende_de, 'depende_de').map(real)); });
      const moved = reschedule(S, p.id, o.autoSchedule, new Set(made.map((t) => t.id)));
      return compact({ projeto: p.name, criadas: made.map((t) => showTask(S, t)), datas_ajustadas: moved });
    },
  },
  editar_tarefas: {
    title: 'Editar tarefas', description: 'Altera uma ou várias tarefas ou entregas pelo id: datas, horários, progresso, conclusão, prioridade, tags, observações, tarefa-mãe e dependências. Só muda os campos enviados.',
    schema: schema({
      tarefas: {
        type: 'array', minItems: 1, maxItems: 100,
        items: {
          type: 'object', additionalProperties: false, required: ['id'],
          properties: { id: str('Id da tarefa.'), ...TASK_FIELDS, tarefa_mae: nullable('Id da nova tarefa-mãe. null tira do grupo.'), depende_de: { type: 'array', items: { type: 'string' }, description: 'Lista completa de ids (substitui a anterior).' } },
        },
      },
    }, ['tarefas']),
    run: (S, a, o) => {
      const items = list(a.tarefas, 'tarefas');
      if (!items.length || items.length > 100) fail('tarefas: envie de 1 a 100 itens.');
      const touched = new Map();
      for (const x of items) {
        if (!x || typeof x !== 'object') fail('tarefas: cada item precisa ser um objeto.');
        checkKeys(x, TOOLS.editar_tarefas.schema.properties.tarefas.items, 'tarefas');
        const t = byId(S.tasks, x.id, 'a tarefa');
        const group = TaskTree.hasChildren(S.tasks, t.id);
        if (x.tipo === 'entrega' && group) fail(`"${t.title}" tem subtarefas e não pode virar entrega.`);
        applyTask(S, t, x, { group });
        if (has(x, 'tarefa_mae')) setParent(S, t, x.tarefa_mae);
        if (has(x, 'depende_de')) setDeps(S, t, x.depende_de);
        touched.set(t.id, t);
      }
      const moved = [...new Set([...touched.values()].map((t) => t.projectId))].flatMap((pid) => reschedule(S, pid, o.autoSchedule, touched));
      return compact({ alteradas: [...touched.values()].map((t) => showTask(S, t)), datas_ajustadas: moved });
    },
  },
  criar_reuniao: {
    title: 'Criar reunião', description: 'Cria uma reunião num projeto. Ela aparece no cronograma, no calendário e no painel do app. Não envia convite a ninguém.',
    schema: schema({ projeto: PROJECT, ...MEETING_FIELDS }, ['projeto', 'titulo', 'data', 'hora_inicio']),
    run: (S, a) => {
      const p = findProject(S, a.projeto);
      const m = { id: U.uid(), projectId: p.id, title: '', date: '', start: '', end: '', link: '', location: '', participants: '', notes: '', remind: 10, logHours: false, taskId: null };
      for (const k of ['titulo', 'data', 'hora_inicio']) if (!has(a, k)) fail(`${k}: é obrigatório.`);
      applyMeeting(S, m, a);
      S.meetings.push(m);
      return { projeto: p.name, criada: showMeeting(m) };
    },
  },
  editar_reuniao: {
    title: 'Editar reunião', description: 'Altera uma reunião pelo id. Só muda os campos enviados.',
    schema: schema({ id: str('Id da reunião.'), ...MEETING_FIELDS }, ['id']),
    run: (S, a) => { const m = byId(S.meetings, a.id, 'a reunião'); applyMeeting(S, m, a); return { alterada: showMeeting(m) }; },
  },
  criar_anotacao: {
    title: 'Criar anotação', description: 'Cria uma anotação num projeto. O texto aceita Markdown simples: títulos com #, listas, "- [ ]" e **negrito**.',
    schema: schema({ projeto: PROJECT, titulo: str('Título.'), texto: str('Conteúdo.') }, ['projeto', 'titulo', 'texto']),
    run: (S, a) => {
      const p = findProject(S, a.projeto);
      const n = { id: U.uid(), projectId: p.id, title: text(a.titulo, 'titulo', { required: true }), body: text(a.texto, 'texto', LONG), pinned: false, updatedAt: new Date().toISOString() };
      S.notes.push(n);
      return { projeto: p.name, criada: { id: n.id, titulo: n.title } };
    },
  },
  editar_anotacao: {
    title: 'Editar anotação', description: 'Altera uma anotação pelo id. Prefira "acrescentar", que põe o texto no fim e mantém o que já existe; "texto" substitui tudo.',
    schema: schema({ id: str('Id da anotação.'), titulo: str('Novo título.'), acrescentar: str('Texto a pôr no fim.'), texto: str('Texto novo, no lugar do anterior.') }, ['id']),
    run: (S, a) => {
      const n = byId(S.notes, a.id, 'a anotação');
      if (has(a, 'texto') && has(a, 'acrescentar')) fail('Use "texto" ou "acrescentar", não os dois.');
      if (has(a, 'titulo')) n.title = text(a.titulo, 'titulo', { required: true });
      if (has(a, 'texto')) n.body = text(a.texto, 'texto', LONG);
      if (has(a, 'acrescentar')) n.body = [n.body, text(a.acrescentar, 'acrescentar', LONG)].filter(Boolean).join('\n\n');
      n.updatedAt = new Date().toISOString();
      return { alterada: { id: n.id, titulo: n.title, texto: n.body } };
    },
  },
};

function checkKeys(a, sch, where = '') {
  const extra = Object.keys(a).filter((k) => !sch.properties[k]);
  if (extra.length) fail(`${where ? `${where}: ` : ''}campo desconhecido: ${extra.join(', ')}. Campos aceitos: ${Object.keys(sch.properties).join(', ')}.`);
  for (const k of sch.required || []) if (!has(a, k) || a[k] === null) fail(`${where ? `${where}: ` : ''}falta o campo ${k}.`);
}

// O que mudou entre dois estados: só os itens novos ou alterados de cada lista.
const LISTS = ['projects', 'tasks', 'notes', 'meetings', 'timeEntries'];
function diff(before, after) {
  const patch = {};
  for (const k of LISTS) {
    const old = new Map(before[k].map((x) => [x.id, JSON.stringify(x)]));
    const items = after[k].filter((x) => old.get(x.id) !== JSON.stringify(x));
    if (items.length) patch[k] = items;
  }
  return patch;
}

// ---------- Execução ----------
// store: { settings: { enabled, bases, autoSchedule }, bases: [{id,name}], openId (base aberta no app, ou null), load(id), save(id, estado, patch) }
function execute(store, name, args) {
  const tool = Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name] : null;
  if (!tool) fail(`Ação desconhecida: ${name}.`);
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (!store.settings.enabled) fail('O acesso do assistente está desligado. A pessoa pode ligar no Organizador, em Ajustes → Assistente (Claude).');
  const allowed = store.bases.filter((b) => store.settings.bases.includes(b.id));
  if (!allowed.length) fail('Nenhuma base foi liberada para o assistente. A pessoa pode escolher em Ajustes → Assistente (Claude).');
  checkKeys(a, tool.schema);
  if (name === 'listar_bases') return { hoje: U.todayKey(), bases: allowed.map((b) => ({ id: b.id, nome: b.name, aberta_no_app: b.id === store.openId })) };
  let base;
  if (has(a, 'base')) {
    const found = allowed.filter((b) => b.id === a.base || same(b.name, a.base));
    if (found.length !== 1) fail(`${found.length ? 'Há mais de uma base com esse nome; use o id' : `A base "${a.base}" não existe ou não foi liberada`}. Bases liberadas: ${allowed.map((b) => `${b.name} (${b.id})`).join('; ')}.`);
    [base] = found;
  } else {
    base = allowed.find((b) => b.id === store.openId) || (allowed.length === 1 ? allowed[0] : fail(`Diga em qual base: ${allowed.map((b) => `${b.name} (${b.id})`).join('; ')}.`));
  }
  const before = store.load(base.id);
  if (tool.read) return { base: base.name, ...tool.run(before, a, store.settings) };
  const next = JSON.parse(JSON.stringify(before));
  const result = tool.run(next, a, store.settings);
  const patch = diff(before, next);
  if (!Object.keys(patch).length) return { base: base.name, aviso: 'Nada mudou: os dados já estavam assim.', ...result };
  const warning = store.save(base.id, next, patch);
  return { base: base.name, ...(warning ? { aviso: warning } : {}), ...result };
}

const isWrite = (name) => !!TOOLS[name] && !TOOLS[name].read;
const describe = () => Object.entries(TOOLS).map(([name, t]) => ({
  name, title: t.title, description: t.description, inputSchema: t.schema,
  annotations: { title: t.title, readOnlyHint: !!t.read, destructiveHint: /^(editar|corrigir)_/.test(name), openWorldHint: false },
}));

module.exports = { execute, describe, isWrite, ToolError };

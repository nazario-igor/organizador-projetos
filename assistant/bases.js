// Arquivos das bases de dados: usado pelo app (main.js) e pelo conector do assistente (mcp.js).
const fs = require('fs');
const path = require('path');

const DATA_FILENAME = 'organizador-dados.json';
const BASES_FILENAME = 'organizador-bases.json';
const MAIN_BASE = 'principal'; // a base de sempre: usa o arquivo original (compatível com a versão 1.0.x)

const validBaseId = (id) => typeof id === 'string' && /^[a-z0-9]{4,40}$/i.test(id);
const baseFile = (id, dir) => path.join(dir, id === MAIN_BASE ? DATA_FILENAME : `organizador-dados-${id}.json`);
const backupDir = (id, dir) => (id === MAIN_BASE ? path.join(dir, 'backups') : path.join(dir, 'backups', id));

function readBases(dir) {
  let list = [];
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, BASES_FILENAME), 'utf8'));
    if (Array.isArray(j.bases)) list = j.bases.filter((b) => b && validBaseId(b.id) && typeof b.name === 'string');
  } catch { /* ainda não há lista: só a base principal */ }
  const seen = new Set();
  list = list.filter((b) => !seen.has(b.id) && seen.add(b.id)).map((b) => ({ id: b.id, name: b.name.trim().slice(0, 60) || 'Sem nome' }));
  if (!list.some((b) => b.id === MAIN_BASE)) list.unshift({ id: MAIN_BASE, name: 'Principal' });
  return list;
}

function defaultState() {
  return {
    version: 1,
    projects: [],
    tasks: [],
    notes: [],
    meetings: [],
    timeEntries: [],
    timer: { running: false, projectId: null, taskId: null, description: '', startedAt: null },
  };
}
function normalize(s) {
  const d = defaultState();
  s = Object.assign(d, s && typeof s === 'object' ? s : {});
  for (const k of ['projects', 'tasks', 'notes', 'meetings', 'timeEntries']) if (!Array.isArray(s[k])) s[k] = [];
  s.timer = Object.assign(defaultState().timer, s.timer || {});
  return s;
}
const readStateFile = (file) => normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
function writeStateFile(file, state) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, file);
}

// Cópia da base antes de o assistente alterar algo: no máximo uma a cada 10 minutos, guardando as 30 mais recentes.
function assistantBackup(id, dir) {
  const file = baseFile(id, dir);
  if (!fs.existsSync(file)) return;
  const bdir = backupDir(id, dir);
  fs.mkdirSync(bdir, { recursive: true });
  const list = () => fs.readdirSync(bdir).filter((f) => /^antes-do-assistente-.*\.json$/.test(f)).sort();
  const now = new Date();
  const last = list().pop();
  if (last && now - fs.statSync(path.join(bdir, last)).ctimeMs < 10 * 60 * 1000) return;
  const p = (n) => String(n).padStart(2, '0');
  fs.copyFileSync(file, path.join(bdir, `antes-do-assistente-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}h${p(now.getMinutes())}m${p(now.getSeconds())}.json`));
  const all = list();
  while (all.length > 30) fs.unlinkSync(path.join(bdir, all.shift()));
}

module.exports = { DATA_FILENAME, BASES_FILENAME, MAIN_BASE, validBaseId, baseFile, backupDir, readBases, defaultState, normalize, readStateFile, writeStateFile, assistantBackup };

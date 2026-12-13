// Processo principal: janela, ícone na barra de menus, armazenamento e timer.
const {
  app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, dialog, shell,
  Notification, powerMonitor, nativeTheme, clipboard,
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const bases = require('./assistant/bases');
const assistantLink = require('./assistant/link');
const assistantTools = require('./assistant/tools');

const { BASES_FILENAME, MAIN_BASE } = bases;
let config = { dataDir: null, theme: 'system', activeBase: MAIN_BASE };
let currentBase = MAIN_BASE;
let state = null;
let win = null;
let tray = null;
let lastWriteMtime = 0;
let saveTimer = null;
let trayTick = null;
let isQuitting = false;
let muteBroadcast = false; // ações vindas da própria janela já recebem o estado na resposta

// Permite rodar com uma pasta de dados separada (usado nos testes).
if (process.env.ORGANIZADOR_USER_DATA) app.setPath('userData', process.env.ORGANIZADOR_USER_DATA);

// ---------- Utilidades ----------
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad = (n) => String(n).padStart(2, '0');
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function hm(ms) {
  const m = Math.round(ms / 60000);
  return `${Math.floor(m / 60)}h${pad(m % 60)}`;
}

// ---------- Configuração e dados ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
const dataDir = () => config.dataDir || app.getPath('userData');

// ---------- Bases de dados ----------
// Cada base é um arquivo próprio na pasta de dados. A lista (com os nomes) fica em organizador-bases.json,
// na mesma pasta, para valer também no outro Mac. A base "principal" é o arquivo de sempre.
const { normalize, defaultState, readStateFile } = bases;
const baseFile = (id, dir = dataDir()) => bases.baseFile(id, dir);
const dataFile = () => baseFile(currentBase);
const backupDir = (id = currentBase) => bases.backupDir(id, dataDir());
const readBases = (dir = dataDir()) => bases.readBases(dir);
function writeBases(list, dir = dataDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, BASES_FILENAME);
  fs.writeFileSync(f + '.tmp', JSON.stringify({ version: 1, bases: list }, null, 1));
  fs.renameSync(f + '.tmp', f);
}
const baseName = (id = currentBase) => (readBases().find((b) => b.id === id) || { name: 'Principal' }).name;

function loadConfig() {
  try { config = { ...config, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) }; } catch { /* primeira execução */ }
}

// ---------- Pasta de dados acessível? (pendrive / HD externo podem estar desconectados) ----------
const dirUsable = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const dataAvailable = () => dirUsable(dataDir());

// Ao abrir: se a pasta escolhida não está acessível, pergunta antes de seguir (em vez de abrir outra pasta sem avisar).
function ensureDataDir() {
  while (config.dataDir && !dirUsable(config.dataDir)) {
    const r = dialog.showMessageBoxSync({
      type: 'warning',
      message: 'A pasta de dados não está acessível.',
      detail: `${config.dataDir}\n\nSe ela fica num pendrive ou HD externo, conecte o disco e clique em "Tentar de novo".`,
      buttons: ['Tentar de novo', 'Escolher outra pasta…', 'Sair'], defaultId: 0, cancelId: 2,
    });
    if (r === 2) return false;
    if (r === 1) {
      const p = dialog.showOpenDialogSync({ title: 'Escolha a pasta de dados', buttonLabel: 'Usar esta pasta', properties: ['openDirectory', 'createDirectory'] });
      if (p && p[0]) { config.dataDir = p[0]; saveConfig(); }
    }
  }
  return true;
}

// Gravação que falhou (disco desconectado com o app aberto): guarda uma cópia na pasta do app,
// avisa e tenta de novo a cada 10 segundos até a pasta voltar.
const pendingFile = () => path.join(app.getPath('userData'), `organizador-nao-salvo-${currentBase}.json`);
let saveFailed = false;
let saveRetry = null;
function sendDataStatus() {
  if (win && !win.isDestroyed()) win.webContents.send('data:status', { ok: !saveFailed, dir: dataDir() });
}
function onSaveFailed() {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(pendingFile(), JSON.stringify({ ...state, savedFor: { dir: dataDir(), base: currentBase, at: new Date().toISOString() } }, null, 1));
  } catch { /* último recurso */ }
  if (saveFailed) return;
  saveFailed = true;
  if (Notification.isSupported()) {
    new Notification({ title: 'Não consegui salvar', body: 'A pasta de dados não está acessível (disco desconectado?). Suas alterações ficam guardadas e são salvas quando ela voltar.' }).show();
  }
  saveRetry = setInterval(() => { if (dataAvailable()) writeNow(); }, 10 * 1000);
  sendDataStatus();
}
function onSaveRecovered() {
  saveFailed = false;
  clearInterval(saveRetry);
  saveRetry = null;
  try { fs.unlinkSync(pendingFile()); } catch { /* já não existe */ }
  if (Notification.isSupported()) new Notification({ title: 'Dados salvos', body: 'A pasta de dados voltou e as alterações foram salvas.' }).show();
  sendDataStatus();
}
// Ao abrir: alterações que ficaram guardadas à parte da última vez.
function checkPendingSave() {
  const f = pendingFile();
  if (!fs.existsSync(f)) return;
  let pending;
  try { pending = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return; }
  const at = pending.savedFor && pending.savedFor.at;
  const r = dialog.showMessageBoxSync({
    type: 'warning', buttons: ['Recuperar alterações', 'Manter os dados da pasta'], defaultId: 0, cancelId: 1,
    message: 'Há alterações que não foram salvas da última vez.',
    detail: `Em ${fmtDate(at ? new Date(at).getTime() : 0)}, a pasta de dados não estava acessível (disco desconectado?) e o app guardou as alterações à parte.\n\n"Recuperar" substitui os dados da base “${baseName()}” por essa cópia; os dados atuais da pasta ficam guardados com a terminação ".antes-recuperar".`,
  });
  if (r === 0) {
    try { if (fs.existsSync(dataFile())) fs.copyFileSync(dataFile(), `${dataFile()}.antes-recuperar-${Date.now()}.json`); } catch { /* segue */ }
    delete pending.savedFor;
    state = normalize(pending);
    if (writeNow()) { try { fs.unlinkSync(f); } catch { /* ignora */ } }
  } else {
    try { fs.renameSync(f, f.replace(/\.json$/, `-descartado-${Date.now()}.json`)); } catch { /* ignora */ }
  }
}
function saveConfig() {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(config, null, 2));
}

let startupNotice = null; // aviso mostrado quando a janela abrir (arquivo restaurado, timer recuperado)

function loadState() {
  const wanted = config.activeBase || MAIN_BASE;
  currentBase = readBases().some((b) => b.id === wanted) ? wanted : MAIN_BASE;
  try {
    state = readStateFile(dataFile());
    lastWriteMtime = fs.statSync(dataFile()).mtimeMs;
    return;
  } catch (e) {
    if (e.code === 'ENOENT') { state = defaultState(); return; }
  }
  // Arquivo ilegível: guarda uma cópia e tenta o backup diário mais recente que esteja bom.
  const bad = `${dataFile()}.ilegivel-${Date.now()}.json`;
  try { fs.copyFileSync(dataFile(), bad); } catch { /* ignora */ }
  let backups = [];
  try { backups = fs.readdirSync(backupDir()).filter((f) => /^organizador-.*\.json$/.test(f)).sort().reverse(); } catch { /* sem backups */ }
  for (const f of backups) {
    try {
      state = readStateFile(path.join(backupDir(), f));
      writeNow();
      startupNotice = { type: 'warning', message: 'O arquivo de dados estava danificado.', detail: `Restaurei automaticamente o backup ${f}. O arquivo danificado foi guardado como ${path.basename(bad)}, na pasta de dados.` };
      return;
    } catch { /* tenta o próximo */ }
  }
  state = defaultState();
  startupNotice = { type: 'warning', message: 'O arquivo de dados estava danificado.', detail: `Não encontrei um backup válido, então o app começou vazio. O arquivo danificado foi guardado como ${path.basename(bad)}; use "Importar backup…" se tiver uma cópia.` };
}

function writeNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const f = dataFile();
  try {
    if (!dataAvailable()) {
      if (config.dataDir) throw new Error('pasta de dados inacessível');
      fs.mkdirSync(dataDir(), { recursive: true }); // pasta padrão: cria na primeira vez
    }
    bases.writeStateFile(f, state);
    lastWriteMtime = fs.statSync(f).mtimeMs;
  } catch {
    onSaveFailed();
    return false;
  }
  if (saveFailed) onSaveRecovered();
  return true;
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeNow, 400);
}

// Uma cópia por dia na pasta "backups", mantendo as 20 mais recentes.
function dailyBackup() {
  try {
    if (!fs.existsSync(dataFile())) return;
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const name = `organizador-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
    const target = path.join(dir, name);
    if (!fs.existsSync(target)) fs.copyFileSync(dataFile(), target);
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('organizador-') && f.endsWith('.json')).sort();
    while (files.length > 20) fs.unlinkSync(path.join(dir, files.shift()));
  } catch { /* backup é opcional */ }
}

// Se o arquivo mudou por fora (ex.: iCloud sincronizou do outro Mac), recarrega.
function checkExternalChange() {
  if (saveTimer || saveFailed) return;
  try {
    const m = fs.statSync(dataFile()).mtimeMs;
    if (m > lastWriteMtime + 1) {
      let incoming;
      try { incoming = readStateFile(dataFile()); } catch { return; } // ainda sincronizando: tenta de novo depois
      const timer = state.timer;
      state = incoming;
      if (timer.running) state.timer = timer;
      lastWriteMtime = m;
      broadcast();
      updateTray();
    }
  } catch { /* sem arquivo ainda */ }
}

function broadcast() {
  if (win && !win.isDestroyed()) win.webContents.send('state:changed', state);
}
function changed() {
  scheduleSave();
  if (!muteBroadcast) broadcast();
  updateTray();
}

// A janela recebe a base nova inteira (e volta para o Painel).
function broadcastBase() {
  if (win && !win.isDestroyed()) win.webContents.send('base:changed', { state, base: { id: currentBase, name: baseName() } });
}
function showStartupNotice() {
  if (!startupNotice || !win || win.isDestroyed() || !win.isVisible()) return;
  const n = startupNotice;
  startupNotice = null;
  dialog.showMessageBox(win, { type: n.type, message: n.message, detail: n.detail });
}

function listBases() {
  return {
    active: currentBase,
    bases: readBases().map((b) => {
      const info = { ...b, main: b.id === MAIN_BASE, current: b.id === currentBase, projects: 0, hours: 0 };
      try {
        const s = b.id === currentBase ? state : readStateFile(baseFile(b.id));
        info.projects = s.projects.filter((p) => !p.archived).length;
        info.hours = Math.round(s.timeEntries.reduce((a, e) => a + (new Date(e.end) - new Date(e.start)), 0) / 3600000);
      } catch { info.missing = !fs.existsSync(baseFile(b.id)); }
      return info;
    }),
  };
}

function warnUnavailable() {
  dialog.showMessageBox(win, { type: 'warning', message: 'A pasta de dados não está acessível.', detail: `${dataDir()}\n\nSe ela fica num pendrive ou HD externo, conecte o disco de novo.` });
}

async function switchBase(id) {
  if (id === currentBase) return true;
  if (!dataAvailable()) { warnUnavailable(); return false; }
  if (!readBases().some((b) => b.id === id)) return false;
  // Base listada mas sem arquivo (ex.: o iCloud ainda não trouxe do outro Mac): não abre vazia.
  if (id !== MAIN_BASE && !fs.existsSync(baseFile(id))) return false;
  await requestRendererFlush();
  if (state.timer.running) timerPause(); // as horas ficam na base em que foram gravadas
  writeNow();
  config.activeBase = id;
  saveConfig();
  loadState();
  recoverTimer();
  dailyBackup();
  broadcastBase();
  updateTray();
  showStartupNotice();
  return true;
}

// Cria uma base vazia ou cópia de outra (copyFrom). Com withProfile, leva só o perfil da base atual.
function createBase({ name, copyFrom, withProfile } = {}) {
  if (!dataAvailable()) { warnUnavailable(); return null; }
  const list = readBases();
  const id = uid();
  let s = defaultState();
  if (copyFrom) {
    if (!list.some((b) => b.id === copyFrom)) return null;
    if (copyFrom === currentBase) writeNow();
    try { s = readStateFile(baseFile(copyFrom)); } catch { return null; }
    s.timer = { ...defaultState().timer, projectId: s.timer.projectId };
  } else if (withProfile && state.profile) {
    s.profile = JSON.parse(JSON.stringify(state.profile));
  }
  const f = baseFile(id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(s, null, 1));
  list.push({ id, name: String(name || '').trim().slice(0, 60) || 'Nova base' });
  writeBases(list);
  buildTrayMenu();
  return id;
}

function renameBase(id, name) {
  const list = readBases();
  const b = list.find((x) => x.id === id);
  const n = String(name || '').trim().slice(0, 60);
  if (!b || !n) return false;
  b.name = n;
  writeBases(list);
  buildTrayMenu();
  if (id === currentBase) broadcastBaseName();
  return true;
}
function broadcastBaseName() {
  if (win && !win.isDestroyed()) win.webContents.send('base:renamed', { id: currentBase, name: baseName() });
}

// Excluir manda o arquivo (e os backups da base) para o Lixo — dá para recuperar de lá.
async function deleteBase(id) {
  if (id === MAIN_BASE || id === currentBase) return false;
  const list = readBases();
  const b = list.find((x) => x.id === id);
  if (!b) return false;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Mover para o Lixo', 'Cancelar'], defaultId: 1, cancelId: 1,
    message: `Excluir a base “${b.name}”?`,
    detail: 'O arquivo da base e os backups dela vão para o Lixo do Mac. Enquanto você não esvaziar o Lixo, dá para recuperá-los.',
  });
  if (response !== 0) return false;
  for (const p of [baseFile(id), backupDir(id)]) {
    if (fs.existsSync(p)) { try { await shell.trashItem(p); } catch { /* segue */ } }
  }
  writeBases(list.filter((x) => x.id !== id));
  buildTrayMenu();
  return true;
}


// ---------- Timer ----------
function timerStart({ projectId, taskId, description } = {}) {
  if (state.timer.running) timerPause();
  const pid = projectId || state.timer.projectId;
  if (!pid || !state.projects.find((p) => p.id === pid)) return;
  state.timer = {
    running: true,
    projectId: pid,
    taskId: taskId !== undefined ? taskId : (pid === state.timer.projectId ? state.timer.taskId : null),
    description: description !== undefined ? description : (pid === state.timer.projectId ? state.timer.description : ''),
    startedAt: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
  };
  changed();
}

function timerPause() {
  const t = state.timer;
  if (!t.running) return;
  const end = new Date();
  // Trechos com menos de 30 segundos (Rec e Pausar sem querer) não viram registro.
  if (end - new Date(t.startedAt) >= 30 * 1000) {
    state.timeEntries.push({
      id: uid(), projectId: t.projectId, taskId: t.taskId || null,
      description: t.description || '', start: t.startedAt, end: end.toISOString(),
    });
  }
  state.timer = { ...t, running: false, startedAt: null, lastSeen: null };
  changed();
}

// O app foi fechado à força com o timer ligado: salva o trecho até a última marca (gravada a cada minuto).
function recoverTimer() {
  const t = state.timer;
  if (!t.running) return;
  const end = t.lastSeen ? new Date(t.lastSeen) : null;
  if (end && end - new Date(t.startedAt) >= 60 * 1000) {
    state.timeEntries.push({ id: uid(), projectId: t.projectId, taskId: t.taskId || null, description: t.description || '', start: t.startedAt, end: end.toISOString() });
    startupNotice ||= {
      type: 'info', message: 'O timer estava ligado quando o app foi fechado.',
      detail: `Salvei as horas até ${pad(end.getHours())}:${pad(end.getMinutes())}, o último momento registrado. Confira em Horas e ajuste se precisar.`,
    };
  }
  state.timer = { ...t, running: false, startedAt: null, lastSeen: null };
  scheduleSave();
}

// Pede para a janela salvar o que ainda não salvou (espera no máximo 1 segundo).
function requestRendererFlush(timeout = 1000) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) { resolve(); return; }
    const done = () => { clearTimeout(timer); ipcMain.removeListener('app:flushed', done); resolve(); };
    const timer = setTimeout(done, timeout);
    ipcMain.once('app:flushed', done);
    win.webContents.send('app:flush');
  });
}

function timerUpdate(patch) {
  const allowed = ['projectId', 'taskId', 'description'];
  const t = state.timer;
  // Trocar de projeto com o timer rodando fecha o trecho atual e abre outro.
  if (t.running && patch.projectId && patch.projectId !== t.projectId) {
    timerPause();
    timerStart({ projectId: patch.projectId, taskId: patch.taskId || null, description: patch.description ?? t.description });
    return;
  }
  for (const k of allowed) if (k in patch) t[k] = patch[k];
  changed();
}


// ---------- Atualizações (consulta o GitHub Releases do repositório público de versões) ----------
const APP_PKG = require('./package.json');
const APP_VERSION = APP_PKG.version;
const UPDATE_REPO = (APP_PKG.updates || {}).repo || '';
let updateInfo = null;

// Compara versões "1.2.10" x "1.2.9".
function isNewer(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

async function fetchLatestRelease() {
  // Para testes: ORGANIZADOR_UPDATE_TEST aponta para um JSON no formato da API do GitHub.
  if (process.env.ORGANIZADOR_UPDATE_TEST) return JSON.parse(fs.readFileSync(process.env.ORGANIZADOR_UPDATE_TEST, 'utf8'));
  if (!UPDATE_REPO || process.env.ORGANIZADOR_NO_UPDATE) return null;
  const { net } = require('electron');
  const headers = { 'User-Agent': 'organizador-projetos-app' };
  // Primeiro o arquivo publicado junto com a versão (scripts/release.js): não passa pelo limite de consultas do GitHub.
  try {
    const r = await net.fetch(`https://github.com/${UPDATE_REPO}/releases/latest/download/atualizacao.json`, { headers, cache: 'no-store' });
    if (r.ok) { const rel = await r.json(); if (rel && rel.tag_name && Array.isArray(rel.assets)) return rel; }
  } catch { /* tenta a consulta normal */ }
  // Reserva: a consulta pública, limitada a 60 por hora por endereço de internet (somando outros programas e pessoas).
  const res = await net.fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { ...headers, Accept: 'application/vnd.github+json' } });
  if (res.status === 404) return null; // ainda não há versão publicada
  if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
    const at = new Date(+res.headers.get('x-ratelimit-reset') * 1000 || Date.now() + 3600000);
    throw Object.assign(new Error('limite de consultas'), { retryAt: at });
  }
  if (!res.ok) throw new Error(`GitHub respondeu ${res.status}`);
  return res.json();
}

async function checkForUpdates({ manual = false } = {}) {
  if (!manual && config.autoUpdate === false) return null;
  try {
    const rel = await fetchLatestRelease();
    config.lastUpdateCheck = new Date().toISOString();
    saveConfig();
    const latest = rel ? String(rel.tag_name || '').replace(/^v/i, '') : '';
    if (rel && latest && isNewer(latest, APP_VERSION)) {
      const dmg = (rel.assets || []).find((a) => /\.dmg$/i.test(a.name));
      const zipAsset = (rel.assets || []).find((a) => /\.zip$/i.test(a.name));
      const sha = zipAsset && /^sha256:([0-9a-f]{64})$/i.exec(zipAsset.digest || '');
      const zip = sha ? { url: zipAsset.browser_download_url, size: zipAsset.size, sha256: sha[1].toLowerCase() } : null;
      const isNew = !updateInfo || updateInfo.version !== latest;
      updateInfo = {
        version: latest, current: APP_VERSION, notes: rel.body || '', name: rel.name || `Versão ${latest}`,
        url: dmg ? dmg.browser_download_url : rel.html_url, page: rel.html_url, date: rel.published_at,
        zip, auto: !!zip && canSelfUpdate(),
      };
      if (win && !win.isDestroyed()) win.webContents.send('update:available', updateInfo);
      buildTrayMenu();
      if (isNew && !manual && Notification.isSupported()) {
        const n = new Notification({ title: 'Nova versão do Organizador', body: `A versão ${latest} está disponível. Clique para ver as novidades.` });
        n.on('click', () => { showWindow(); setTimeout(() => win.webContents.send('update:open'), 400); });
        n.show();
      }
      if (manual) { showWindow(); win.webContents.send('update:open'); }
      return updateInfo;
    }
    if (manual) {
      dialog.showMessageBox(win, {
        type: 'info', message: 'Você está com a versão mais recente.',
        detail: UPDATE_REPO || process.env.ORGANIZADOR_UPDATE_TEST ? `Versão instalada: ${APP_VERSION}` : 'As atualizações ainda não foram configuradas.',
      });
    }
  } catch (e) {
    if (manual) dialog.showMessageBox(win, { type: 'warning', message: 'Não consegui verificar atualizações.', detail: e.retryAt
      ? `O GitHub limita quantas consultas sua rede pode fazer por hora, e esse limite foi atingido. Tente de novo depois das ${pad(e.retryAt.getHours())}:${pad(e.retryAt.getMinutes())}.`
      : `Confira a internet e tente de novo.\n(${e.message})` });
    // Provavelmente sem internet: tenta de novo em 2 minutos (e quando a janela avisar que a conexão voltou). No limite do GitHub, espera ele acabar.
    else { clearTimeout(updateRetry); updateRetry = setTimeout(() => checkForUpdates(), Math.max(2 * 60 * 1000, e.retryAt ? Math.min(e.retryAt - Date.now() + 60000, 2 * 3600000) : 0)); }
  }
  return null;
}
let updateRetry = null;

// ---------- Atualização dentro do app ----------
// Baixa o .zip da versão nova, confere o código SHA-256 publicado pelo GitHub, descompacta, confere versão e
// assinatura e, depois que o app fecha, um pequeno script troca o app antigo pelo novo e abre de novo.
const BUNDLE_ID = 'br.local.organizador-projetos';
const execFileP = (cmd, args) => new Promise((resolve, reject) =>
  execFile(cmd, args, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(String(stdout).trim()))));

function appBundlePath() {
  if (process.env.ORGANIZADOR_UPDATE_TARGET) return process.env.ORGANIZADOR_UPDATE_TARGET; // testes
  if (!app.isPackaged) return null;
  const p = path.resolve(process.execPath, '..', '..', '..');
  return p.endsWith('.app') ? p : null;
}
function canSelfUpdate() {
  const p = appBundlePath();
  // Aberto direto do .dmg ou de uma pasta sem permissão de escrita: só dá para baixar o instalador.
  if (!p || p.startsWith('/Volumes/') || p.includes('/AppTranslocation/')) return false;
  try { fs.accessSync(path.dirname(p), fs.constants.W_OK); fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; }
}

// Espera o app fechar, troca as pastas (voltando a antiga se algo falhar) e abre a versão nova.
const SWAP_SCRIPT = `
PID="$1"; OLD="$2"; NEW="$3"; BAK="$4"; UD="$5"
i=0
while kill -0 "$PID" 2>/dev/null && [ $i -lt 120 ]; do sleep 0.5; i=$((i+1)); done
if mv "$OLD" "$BAK"; then
  if mv "$NEW" "$OLD"; then rm -rf "$BAK"; else mv "$BAK" "$OLD"; fi
fi
/usr/bin/xattr -dr com.apple.quarantine "$OLD" 2>/dev/null
if [ -n "$UD" ]; then /usr/bin/open "$OLD" --env "ORGANIZADOR_USER_DATA=$UD" --env ORGANIZADOR_NO_UPDATE=1
else /usr/bin/open "$OLD"; fi
`;

let installing = false;
async function installUpdate() {
  if (installing || !updateInfo || !updateInfo.auto) return { ok: false, error: 'Atualização automática indisponível.' };
  installing = true;
  const info = updateInfo;
  const send = (phase, pct = 0) => { if (win && !win.isDestroyed()) win.webContents.send('update:progress', { phase, pct }); };
  const work = path.join(app.getPath('temp'), `organizador-atualizacao-${info.version}-${Date.now()}`);
  try {
    const target = appBundlePath();
    fs.mkdirSync(work, { recursive: true });
    const zipFile = path.join(work, 'app.zip');
    // 1. Baixa, calculando o código de verificação durante o download
    send('download', 0);
    const { net } = require('electron');
    const res = await net.fetch(info.zip.url);
    if (!res.ok) throw new Error(`O download falhou (GitHub respondeu ${res.status}).`);
    const total = Number(res.headers.get('content-length')) || info.zip.size || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(zipFile);
    const reader = res.body.getReader();
    let got = 0, lastPct = -1;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      got += value.length;
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      const pct = total ? Math.min(100, Math.floor((got * 100) / total)) : 0;
      if (pct !== lastPct) { lastPct = pct; send('download', pct); }
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    if (hash.digest('hex') !== info.zip.sha256) throw new Error('O arquivo baixado não confere com o publicado (pode ter sido corrompido no caminho).');
    // 2. Descompacta e confere
    send('verify');
    const ext = path.join(work, 'novo');
    await execFileP('/usr/bin/ditto', ['-x', '-k', zipFile, ext]);
    fs.rmSync(zipFile, { force: true });
    const apps = fs.readdirSync(ext).filter((f) => f.endsWith('.app'));
    if (apps.length !== 1) throw new Error('O pacote baixado não tem o app esperado.');
    const newApp = path.join(ext, apps[0]);
    const plist = path.join(newApp, 'Contents', 'Info.plist');
    const ver = await execFileP('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist]);
    const bid = await execFileP('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist]);
    if (ver !== info.version || bid !== BUNDLE_ID) throw new Error(`O pacote baixado não é a versão esperada (${ver}).`);
    await execFileP('/usr/bin/codesign', ['--verify', '--deep', newApp]);
    // 3. Troca depois de fechar
    send('restart');
    config.updatedFrom = APP_VERSION;
    saveConfig();
    spawn('/bin/sh', ['-c', SWAP_SCRIPT, 'sh', String(process.pid), target, newApp, path.join(work, 'anterior.app'), process.env.ORGANIZADOR_USER_DATA || ''],
      { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => { isQuitting = true; app.quit(); }, 600);
    return { ok: true };
  } catch (e) {
    installing = false;
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignora */ }
    send('error');
    return { ok: false, error: e.message };
  }
}

// ---------- Janela ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    title: 'Organizador de Projetos',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1b1f' : '#f6f6f8',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    showStartupNotice();
  });
  win.on('focus', checkExternalChange);
  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      win.hide();
      if (process.platform === 'darwin') app.dock.hide();
    }
  });
  // Links externos abrem no navegador padrão.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); }
  });
}

function showWindow() {
  if (process.platform === 'darwin') app.dock.show();
  if (!win || win.isDestroyed()) createWindow();
  else { win.show(); win.focus(); }
}

// ---------- Ícone na barra de menus ----------
function todayTotalMs() {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  let total = 0;
  for (const e of state.timeEntries) {
    const s = new Date(e.start), en = new Date(e.end);
    if (en > start) total += en - Math.max(s, start);
  }
  if (state.timer.running) total += Date.now() - Math.max(new Date(state.timer.startedAt), start);
  return total;
}

function updateTray() {
  if (!tray) return;
  const t = state.timer;
  if (t.running) {
    tray.setTitle(' ' + clock(Date.now() - new Date(t.startedAt)), { fontType: 'monospacedDigit' });
    if (!trayTick) trayTick = setInterval(updateTrayTitle, 1000);
  } else {
    tray.setTitle('');
    clearInterval(trayTick);
    trayTick = null;
  }
  buildTrayMenu();
}
function updateTrayTitle() {
  if (tray && state.timer.running) {
    tray.setTitle(' ' + clock(Date.now() - new Date(state.timer.startedAt)), { fontType: 'monospacedDigit' });
  }
}

function buildTrayMenu() {
  const t = state.timer;
  const projects = state.projects.filter((p) => p.status !== 'concluido' && !p.archived);
  const current = state.projects.find((p) => p.id === t.projectId);
  const items = [];
  if (t.running) {
    items.push({ label: `● Gravando: ${current ? current.name : '—'}`, enabled: false });
    if (t.description) items.push({ label: `   ${t.description}`, enabled: false });
    items.push({ label: 'Pausar', accelerator: 'Space', click: timerPause });
  } else {
    items.push({ label: 'Timer pausado', enabled: false });
    if (current) items.push({ label: `▶ Gravar em “${current.name}”`, click: () => timerStart({ projectId: current.id }) });
  }
  items.push({
    label: 'Gravar em…',
    enabled: projects.length > 0,
    submenu: projects.length
      ? projects.map((p) => ({ label: p.name, type: 'radio', checked: t.running && p.id === t.projectId, click: () => timerStart({ projectId: p.id }) }))
      : [{ label: 'Nenhum projeto', enabled: false }],
  });
  items.push({ type: 'separator' });
  items.push({ label: `Hoje: ${hm(todayTotalMs())} registradas`, enabled: false });
  const nm = nextMeetingToday();
  if (nm) {
    items.push({ label: `◷ Reunião às ${nm.m.start}: ${nm.m.title}${nm.m.link ? '  (entrar)' : ''}`, click: () => openMeeting(nm.m) });
  }
  items.push({ type: 'separator' });
  const bases = readBases();
  if (bases.length > 1) {
    items.push({
      label: `Base: ${baseName()}`,
      submenu: bases.map((b) => ({ label: b.name, type: 'radio', checked: b.id === currentBase, click: () => switchBase(b.id) })),
    });
    items.push({ type: 'separator' });
  }
  if (updateInfo) {
    items.push({ label: `⬆ Nova versão ${updateInfo.version} disponível`, click: () => { showWindow(); win.webContents.send('update:open'); } });
    items.push({ type: 'separator' });
  }
  items.push({ label: 'Abrir Organizador', click: showWindow });
  items.push({
    label: 'Abrir ao iniciar o Mac',
    type: 'checkbox',
    checked: app.getLoginItemSettings().openAtLogin,
    click: (mi) => app.setLoginItemSettings({ openAtLogin: mi.checked }),
  });
  items.push({ type: 'separator' });
  items.push({ label: 'Sair', click: () => { isQuitting = true; app.quit(); } });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

// ---------- Reuniões: próxima do dia e lembretes ----------
function meetingStartMs(m) { return new Date(`${m.date}T${m.start}:00`).getTime(); }
function liveMeetingsMain() {
  return (state.meetings || []).filter((m) => {
    const p = state.projects.find((x) => x.id === m.projectId);
    return p && !p.archived && p.status !== 'concluido' && /^\d{4}-\d{2}-\d{2}$/.test(m.date || '') && /^\d{2}:\d{2}$/.test(m.start || '');
  });
}
function nextMeetingToday() {
  const d = new Date();
  const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const now = Date.now();
  const list = liveMeetingsMain().filter((m) => m.date === today && meetingStartMs(m) > now - 15 * 60000).sort((a, b) => a.start.localeCompare(b.start));
  return list[0] ? { m: list[0], key: `${list[0].id}@${list[0].start}` } : null;
}
function openMeeting(m) {
  if (/^https?:\/\//i.test(m.link || '')) shell.openExternal(m.link); else showWindow();
}
const remindedMeetings = new Set();
let lastTrayMeeting = '';
function checkMeetings() {
  if (!state) return;
  const now = Date.now();
  for (const m of liveMeetingsMain()) {
    const mins = Number(m.remind) || 0;
    if (mins <= 0) continue;
    const start = meetingStartMs(m);
    const key = `${m.id}@${m.date}T${m.start}`;
    if (now >= start - mins * 60000 && now < start && !remindedMeetings.has(key)) {
      remindedMeetings.add(key);
      if (!Notification.isSupported()) continue;
      const p = state.projects.find((x) => x.id === m.projectId);
      const left = Math.max(1, Math.round((start - now) / 60000));
      const n = new Notification({ title: `Reunião em ${left} min: ${m.title}`, body: `${m.start}${m.end ? '–' + m.end : ''} · ${p ? p.name : ''}${m.link ? ' · clique para entrar' : ''}` });
      n.on('click', () => openMeeting(m));
      n.show();
    }
  }
  // O item "próxima reunião" do menu acompanha o horário.
  const nm = nextMeetingToday();
  const k = nm ? nm.key : '';
  if (k !== lastTrayMeeting) { lastTrayMeeting = k; buildTrayMenu(); }
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
  img.setTemplateImage(true);
  tray = new Tray(img);
  tray.setToolTip('Organizador de Projetos');
  updateTray();
}

// ---------- Ações de dados (exportar / importar / pasta) ----------
async function exportData() {
  await requestRendererFlush();
  const d = new Date();
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Exportar backup',
    defaultPath: `organizador-backup-${currentBase === MAIN_BASE ? '' : baseName().replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase() + '-'}${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return false;
  fs.writeFileSync(filePath, JSON.stringify(state, null, 1));
  return true;
}

async function importData() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Importar backup', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePaths[0]) return false;
  await requestRendererFlush();
  let incoming;
  try { incoming = normalize(JSON.parse(fs.readFileSync(filePaths[0], 'utf8'))); } catch {
    dialog.showErrorBox('Arquivo inválido', 'Não consegui ler esse arquivo de backup.');
    return false;
  }
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: ['Substituir', 'Cancelar'], defaultId: 1, cancelId: 1,
    message: `Substituir todos os dados da base “${baseName()}” pelos do backup?`,
    detail: `${incoming.projects.length} projeto(s), ${incoming.tasks.length} tarefa(s), ${incoming.timeEntries.length} registro(s) de horas.`,
  });
  if (response !== 0) return false;
  if (state.timer.running) timerPause();
  writeNow();
  try { fs.copyFileSync(dataFile(), dataFile() + `.antes-import-${Date.now()}.json`); } catch { /* ignora */ }
  state = incoming;
  state.timer.running = false;
  changed();
  return true;
}

// Mover a pasta de dados (pasta sincronizada, pendrive, HD externo) ou voltar para a pasta padrão deste Mac.
// Leva todas as bases, a lista de bases e os backups. A pasta anterior não é apagada.
const DATA_FILE_RE = /^organizador-(dados(-[a-z0-9]+)?|bases)\.json$/i;
function newestDataMtime(dir) {
  let m = 0;
  try { for (const f of fs.readdirSync(dir)) if (DATA_FILE_RE.test(f)) m = Math.max(m, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* sem dados */ }
  return m;
}
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function copyDataTo(dir) {
  const list = readBases();
  const stamp = Date.now();
  for (const b of list) {
    const from = baseFile(b.id), to = baseFile(b.id, dir);
    if (!fs.existsSync(from) || path.resolve(from) === path.resolve(to)) continue;
    if (fs.existsSync(to)) fs.copyFileSync(to, `${to}.substituido-${stamp}.json`);
    fs.copyFileSync(from, to);
  }
  writeBases(list, dir);
  try {
    const src = path.join(dataDir(), 'backups');
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dir, 'backups'), { recursive: true, force: false, errorOnExist: false });
  } catch { /* backups são opcionais */ }
}

async function chooseDataDir(toDefault = false) {
  let dir;
  if (toDefault === true) {
    dir = app.getPath('userData');
  } else {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Escolha a nova pasta de dados',
      message: 'Pode ser uma pasta sincronizada (iCloud Drive, Dropbox, Google Drive), um pendrive ou um HD externo.',
      buttonLabel: 'Usar esta pasta',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return false;
    dir = filePaths[0];
  }
  if (path.resolve(dir) === path.resolve(dataDir())) return false;
  try { fs.accessSync(dir, fs.constants.W_OK); } catch {
    await dialog.showMessageBox(win, {
      type: 'warning', message: 'Não consigo gravar nessa pasta.',
      detail: 'Escolha outra pasta ou confira o disco. Alguns pendrives e HDs vêm formatados de um jeito que o Mac só consegue ler (NTFS); nesse caso, formate como exFAT ou APFS.',
    });
    return false;
  }
  const setDir = () => { config.dataDir = toDefault === true ? null : dir; saveConfig(); };
  const available = dataAvailable();
  if (available) {
    await requestRendererFlush();
    if (state.timer.running) timerPause();
    writeNow();
  }
  const theirs = newestDataMtime(dir);
  if (!available) {
    // A pasta atual sumiu (disco desconectado): só passa a usar a nova, sem copiar nada.
    setDir(); loadState(); recoverTimer();
  } else if (theirs) {
    const mine = newestDataMtime(dataDir());
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Usar os dados dessa pasta', 'Levar os dados atuais para lá', 'Cancelar'],
      defaultId: theirs > mine ? 0 : 1, cancelId: 2,
      message: toDefault === true ? 'A pasta padrão deste Mac já tem dados do Organizador.' : 'Essa pasta já tem dados do Organizador.',
      detail: `Dados dessa pasta: última alteração em ${fmtDate(theirs)}.\nDados atuais: última alteração em ${fmtDate(mine)}.\n\nSe você usa essa pasta em outro Mac, escolha "Usar os dados dessa pasta". Se levar os dados atuais, os arquivos que já estavam lá são guardados com a terminação ".substituido".`,
    });
    if (response === 2) return false;
    if (response === 0) { setDir(); loadState(); recoverTimer(); } else { copyDataTo(dir); setDir(); writeNow(); }
  } else {
    copyDataTo(dir); setDir(); writeNow();
  }
  dailyBackup();
  broadcastBase();
  updateTray();
  sendDataStatus();
  showStartupNotice();
  return true;
}

// Mostra a janela e envia um pedido para ela (esperando carregar, se acabou de ser criada).
function sendToWindow(channel) {
  showWindow();
  const wc = win.webContents;
  if (wc.isLoading()) wc.once('did-finish-load', () => setTimeout(() => wc.send(channel), 300));
  else wc.send(channel);
}

function buildAppMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: 'Sobre o Organizador de Projetos' },
        { label: 'Ajustes…', accelerator: 'CmdOrCtrl+,', click: () => sendToWindow('settings:open') },
        { label: 'Verificar atualizações…', click: () => checkForUpdates({ manual: true }) },
        { type: 'separator' },
        { role: 'hide', label: 'Ocultar' }, { role: 'hideOthers', label: 'Ocultar outros' }, { role: 'unhide', label: 'Mostrar tudo' },
        { type: 'separator' },
        { role: 'quit', label: 'Sair' },
      ],
    },
    {
      label: 'Arquivo',
      submenu: [
        { label: 'Exportar backup…', click: exportData },
        { label: 'Importar backup…', click: importData },
        { type: 'separator' },
        { label: 'Mover pasta de dados…', click: () => chooseDataDir() },
        { label: 'Mostrar pasta de dados no Finder', click: () => shell.showItemInFolder(dataFile()) },
        { label: 'Bases de dados…', click: () => sendToWindow('bases:open') },
        { type: 'separator' },
        { role: 'close', label: 'Fechar janela' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Assistente (Claude) ----------
// O conector (assistant/mcp.js) roda dentro do Claude e, com o app aberto, manda os pedidos para cá.
let stopAssistant = null;
let assistantQueue = Promise.resolve();
function syncAssistant() {
  const on = assistantLink.readSettings(config).enabled;
  if (on && !stopAssistant) stopAssistant = assistantLink.listen(app.getPath('userData'), assistantRequest);
  if (!on && stopAssistant) { stopAssistant(); stopAssistant = null; }
}
function assistantRequest(name, args) {
  const job = assistantQueue.then(async () => {
    await requestRendererFlush(); // o que a pessoa acabou de digitar entra antes
    if (!dataAvailable() || saveFailed) throw new Error('A pasta de dados do Organizador não está acessível (disco desconectado?).');
    checkExternalChange();
    return assistantTools.execute({
      settings: assistantLink.readSettings(config), bases: readBases(), openId: currentBase,
      load: (id) => {
        if (id === currentBase) return state;
        try { return readStateFile(baseFile(id)); } catch { throw new Error('Não consegui ler o arquivo dessa base.'); }
      },
      save: assistantSave,
    }, name, args);
  });
  assistantQueue = job.catch(() => {});
  return job;
}
function assistantSave(id, next, patch) {
  if (id !== currentBase) { bases.assistantBackup(id, dataDir()); bases.writeStateFile(baseFile(id), next); return null; }
  writeNow();
  bases.assistantBackup(id, dataDir());
  next.timer = state.timer;
  state = next;
  const ok = writeNow();
  // A janela junta só os itens alterados, para não perder o que estiver sendo editado nela.
  if (win && !win.isDestroyed()) win.webContents.send('assistant:changed', { base: currentBase, patch });
  updateTray();
  return ok ? null : 'A alteração está no app, mas ainda não foi gravada no disco: a pasta de dados não está acessível.';
}

// Como o Claude abre o conector: o próprio executável do app, no modo Node.
const connectorConfig = () => ({ command: process.execPath, args: [path.join(app.getAppPath(), 'assistant', 'mcp.js')], env: { ELECTRON_RUN_AS_NODE: '1' } });
const CONNECTOR = 'organizador-de-projetos';
const claudeConfigPath = () => process.env.ORGANIZADOR_CLAUDE_CONFIG || path.join(app.getPath('appData'), 'Claude', 'claude_desktop_config.json');
function claudeStatus() {
  const f = claudeConfigPath();
  if (!fs.existsSync(path.dirname(f))) return 'missing';
  try {
    const c = (JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers || {})[CONNECTOR];
    const want = connectorConfig();
    return c && c.command === want.command && JSON.stringify(c.args) === JSON.stringify(want.args) ? 'connected' : 'off';
  } catch { return 'off'; }
}
// Acrescenta o conector à configuração do app do Claude, sem mexer no resto (e guarda uma cópia do arquivo anterior).
function connectClaude() {
  if (process.execPath.includes('/AppTranslocation/')) return { error: 'Mova o Organizador para a pasta Aplicativos, abra de novo e tente outra vez.' };
  const f = claudeConfigPath();
  if (!fs.existsSync(path.dirname(f))) return { error: 'Não encontrei o app do Claude neste Mac.' };
  let c = {};
  if (fs.existsSync(f)) {
    try { c = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { c = null; }
    if (!c || typeof c !== 'object' || Array.isArray(c)) return { error: 'O arquivo de configuração do Claude está com um formato que não reconheci, então não mexi nele.' };
    fs.copyFileSync(f, `${f}.antes-organizador`);
  }
  c.mcpServers = { ...(c.mcpServers || {}), [CONNECTOR]: connectorConfig() };
  fs.writeFileSync(f + '.tmp', JSON.stringify(c, null, 2));
  fs.renameSync(f + '.tmp', f);
  return { ok: true };
}
function claudeCodeCommand() {
  const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  const c = connectorConfig();
  return `claude mcp add --scope user ${CONNECTOR} --env ELECTRON_RUN_AS_NODE=1 -- ${q(c.command)} ${q(c.args[0])}`;
}
function assistantInfo() {
  const s = assistantLink.readSettings(config);
  return { enabled: s.enabled, bases: readBases().map((b) => ({ ...b, allowed: s.bases.includes(b.id), current: b.id === currentBase })), claude: claudeStatus() };
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('state:get', () => state);
  ipcMain.handle('state:set', (_e, s, baseId) => {
    // Um salvamento atrasado da base anterior não pode cair na base que acabou de ser aberta.
    if (baseId && baseId !== currentBase) return false;
    const timer = state.timer; // o timer é controlado só por aqui
    state = normalize(s);
    state.timer = timer;
    scheduleSave();
    buildTrayMenu();
    return true;
  });
  const quiet = (fn) => { muteBroadcast = true; try { fn(); } finally { muteBroadcast = false; } return state; };
  ipcMain.handle('timer:start', (_e, opts) => quiet(() => timerStart(opts)));
  ipcMain.handle('timer:pause', () => quiet(timerPause));
  ipcMain.handle('timer:update', (_e, patch) => quiet(() => timerUpdate(patch || {})));
  ipcMain.handle('app:version', () => APP_VERSION);
  ipcMain.handle('update:get', () => updateInfo);
  ipcMain.handle('update:check', () => checkForUpdates({ manual: true }));
  ipcMain.handle('update:download', () => { if (updateInfo) shell.openExternal(updateInfo.url); return !!updateInfo; });
  ipcMain.handle('update:install', installUpdate);
  ipcMain.handle('update:notes', () => {
    if (UPDATE_REPO) shell.openExternal(`https://github.com/${UPDATE_REPO}/releases/tag/v${APP_VERSION}`);
  });
  ipcMain.handle('update:online', () => { if (!updateInfo) checkForUpdates(); });
  ipcMain.handle('theme:get', () => config.theme || 'system');
  ipcMain.handle('theme:set', (_e, theme) => {
    if (!['system', 'light', 'dark'].includes(theme)) return config.theme;
    config.theme = theme;
    nativeTheme.themeSource = theme;
    saveConfig();
    return theme;
  });
  ipcMain.handle('data:info', () => ({
    file: dataFile(), dir: dataDir(), custom: !!config.dataDir, base: baseName(), bases: readBases().length,
    external: dataDir().startsWith('/Volumes/'), available: dataAvailable(), saveFailed,
    version: APP_VERSION, autoUpdate: config.autoUpdate !== false, lastUpdateCheck: config.lastUpdateCheck || null,
  }));
  ipcMain.handle('settings:set', (_e, patch) => {
    if (patch && typeof patch.autoUpdate === 'boolean') { config.autoUpdate = patch.autoUpdate; saveConfig(); }
    if (patch && typeof patch.autoSchedule === 'boolean' && (config.autoSchedule !== false) !== patch.autoSchedule) { config.autoSchedule = patch.autoSchedule; saveConfig(); }
    return true;
  });
  ipcMain.handle('assistant:get', assistantInfo);
  ipcMain.handle('assistant:set', (_e, patch) => {
    const s = assistantLink.readSettings(config);
    const ids = readBases().map((b) => b.id);
    const next = { enabled: s.enabled, bases: s.bases.filter((id) => ids.includes(id)) };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (Array.isArray(patch.bases)) next.bases = patch.bases.filter((id) => ids.includes(id));
    config.assistant = next;
    saveConfig();
    syncAssistant();
    return assistantInfo();
  });
  ipcMain.handle('assistant:connect', connectClaude);
  ipcMain.handle('assistant:copy', () => { clipboard.writeText(claudeCodeCommand()); return true; });
  ipcMain.handle('bases:list', listBases);
  ipcMain.handle('bases:current', () => ({ id: currentBase, name: baseName() }));
  ipcMain.handle('bases:switch', (_e, id) => switchBase(id));
  ipcMain.handle('bases:create', (_e, opts) => createBase(opts || {}));
  ipcMain.handle('bases:rename', (_e, id, name) => renameBase(id, name));
  ipcMain.handle('bases:delete', (_e, id) => deleteBase(id));
  ipcMain.handle('data:export', exportData);
  ipcMain.handle('data:import', importData);
  ipcMain.handle('data:chooseDir', (_e, toDefault) => chooseDataDir(toDefault === true));
  ipcMain.handle('data:reveal', () => shell.showItemInFolder(dataFile()));
  // Links: endereços web abrem no navegador; caminhos do Mac (ex.: Google Drive para computador) no Finder.
  ipcMain.handle('link:open', async (_e, target) => {
    const t = String(target || '').trim();
    if (/^(https?:|mailto:)/i.test(t)) { await shell.openExternal(t); return true; }
    let p = t;
    if (/^file:/i.test(p)) { try { p = decodeURIComponent(new URL(p).pathname); } catch { return false; } }
    if (p.startsWith('~/')) p = path.join(require('os').homedir(), p.slice(2));
    if (!path.isAbsolute(p) || !fs.existsSync(p)) return false;
    // Programas e scripts não são abertos direto (evita executar algo sem querer): só aparecem no Finder.
    const st = fs.statSync(p);
    const risky = /\.(app|command|tool|sh|zsh|bash|csh|fish|py|rb|pl|php|js|scpt|applescript|workflow|action|terminal|pkg|mpkg|jar|prefpane|kext|plugin)$/i.test(p.replace(/\/+$/, ''))
      || (st.isFile() && (st.mode & 0o111));
    if (risky) { shell.showItemInFolder(p); return true; }
    return (await shell.openPath(p)) === '';
  });
  ipcMain.handle('file:saveText', async (_e, { content, defaultName, ext }) => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (canceled || !filePath) return false;
    fs.writeFileSync(filePath, content);
    return true;
  });
  ipcMain.handle('file:savePdf', async (_e, { defaultName, landscape, footer }) => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: String(defaultName || 'relatorio.pdf').replace(/[/\\:]/g, '-'), filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return false;
    const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // As margens do PDF usam a cor de fundo da janela (escura no modo escuro): deixa branca durante a impressão.
    const prevBg = win.getBackgroundColor();
    win.setBackgroundColor('#ffffff');
    let pdf;
    try {
      pdf = await win.webContents.printToPDF({
        printBackground: true, pageSize: 'A4', landscape: !!landscape,
        margins: { top: 0.45, bottom: footer ? 0.6 : 0.45, left: 0.45, right: 0.45 },
        displayHeaderFooter: !!footer,
        headerTemplate: '<div></div>',
        footerTemplate: `<div style="font-size:7.5px;color:#888;width:100%;padding:0 0.45in;display:flex;justify-content:space-between;font-family:-apple-system,Helvetica,sans-serif"><span>${esc(footer)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      });
    } finally {
      win.setBackgroundColor(prevBg);
    }
    fs.writeFileSync(filePath, pdf);
    shell.openPath(filePath);
    return true;
  });
}

// ---------- Ciclo de vida ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(() => {
    app.setName('Organizador de Projetos');
    loadConfig();
    if (config.updatedFrom) {
      if (config.updatedFrom !== APP_VERSION) {
        startupNotice = { type: 'info', message: `Organizador atualizado para a versão ${APP_VERSION}.`, detail: 'Tudo certo: seus dados continuam como estavam. Para ver o que mudou, use Ajustes → Ver novidades.' };
      }
      delete config.updatedFrom;
      saveConfig();
    }
    nativeTheme.themeSource = ['light', 'dark'].includes(config.theme) ? config.theme : 'system';
    if (!ensureDataDir()) { app.exit(0); return; }
    loadState();
    checkPendingSave();
    // Um timer que ficou "rodando" (app encerrado à força) é fechado no reinício, salvando o que der.
    recoverTimer();
    dailyBackup();
    registerIpc();
    syncAssistant();
    buildAppMenu();
    createTray();
    createWindow();
    setInterval(checkExternalChange, 60 * 1000);
    setInterval(checkMeetings, 30 * 1000);
    setTimeout(checkMeetings, 3000);
    setInterval(() => {
      if (state.timer.running) { state.timer.lastSeen = new Date().toISOString(); scheduleSave(); }
    }, 60 * 1000);
    // Procura versão nova logo depois de abrir e depois a cada 6 horas (sem internet, tenta de novo depois).
    setTimeout(() => checkForUpdates(), 5 * 1000);
    powerMonitor.on('resume', () => setTimeout(() => checkForUpdates(), 20 * 1000));
    setInterval(() => checkForUpdates(), 6 * 60 * 60 * 1000);

    // Ao entrar em repouso, pausa o timer para não contar horas com o Mac fechado.
    powerMonitor.on('suspend', () => {
      if (state.timer.running) {
        timerPause();
        writeNow();
        if (Notification.isSupported()) {
          new Notification({ title: 'Timer pausado', body: 'O Mac entrou em repouso, então pausei o contador de horas.' }).show();
        }
      }
    });
  });

  app.on('activate', showWindow);
  let quitReady = false;
  app.on('before-quit', (e) => {
    isQuitting = true;
    if (quitReady || !state) return;
    e.preventDefault();
    requestRendererFlush().then(() => {
      quitReady = true;
      if (stopAssistant) { stopAssistant(); stopAssistant = null; }
      if (state.timer.running) timerPause();
      writeNow();
      app.quit();
    });
  });
  app.on('window-all-closed', () => { /* continua na barra de menus */ });
}

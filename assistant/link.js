// Ligação entre o app aberto e o conector do assistente: um soquete local (arquivo), só deste usuário do Mac. Não usa a rede.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

// O macOS limita o caminho do soquete a 103 caracteres.
function socketPath(userData) {
  const p = path.join(userData, 'assistente.sock');
  return Buffer.byteLength(p) <= 100 ? p : path.join(os.homedir(), '.organizador-assistente.sock');
}
function readSettings(config) {
  const a = (config && config.assistant) || {};
  return { enabled: a.enabled === true, bases: Array.isArray(a.bases) ? a.bases : [], autoSchedule: config.autoSchedule !== false };
}

// onRequest(name, args) devolve (ou promete) o resultado; o erro vira mensagem para o assistente.
function listen(userData, onRequest) {
  const file = socketPath(userData);
  try { fs.unlinkSync(file); } catch { /* não existia */ }
  const server = net.createServer((s) => {
    let buf = '';
    s.setEncoding('utf8');
    s.on('error', () => {});
    s.on('data', async (d) => {
      buf += d;
      if (buf.length > 20 * 1024 * 1024) { s.destroy(); return; }
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      s.removeAllListeners('data');
      let out;
      try { const { name, args } = JSON.parse(line); out = { result: await onRequest(name, args) }; } catch (e) { out = { error: e.message }; }
      s.end(JSON.stringify(out));
    });
  });
  server.on('error', (e) => console.error('Conector do assistente:', e.message));
  const mask = process.umask(0o177); // o soquete já nasce legível só por este usuário
  try { server.listen(file); } finally { process.umask(mask); }
  return () => { server.close(); try { fs.unlinkSync(file); } catch { /* já saiu */ } };
}

module.exports = { socketPath, readSettings, listen };

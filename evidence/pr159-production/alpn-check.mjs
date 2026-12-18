import net from 'node:net';
import tls from 'node:tls';

const HOST = process.argv[2] ?? 'yct.shangxiaoguan.top';
const PROXY = { host: '127.0.0.1', port: 18080 };

function negotiate(protocols) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(PROXY.port, PROXY.host, () => {
      socket.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`);
    });
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      socket.removeListener('data', onData);
      if (!/^HTTP\/1\.[01] 200/.test(buf)) return reject(new Error(`CONNECT failed: ${buf.split('\r\n')[0]}`));
      const t = tls.connect({ socket, servername: HOST, ALPNProtocols: protocols }, () => {
        resolve({ alpn: t.alpnProtocol || 'none', protocol: t.getProtocol(), authorized: t.authorized, subject: t.getPeerCertificate()?.subject?.CN });
        t.end();
      });
      t.on('error', reject);
    };
    socket.on('data', onData);
    socket.on('error', reject);
  });
}

const h2 = await negotiate(['h2', 'http/1.1']);
console.log(`offer=h2,http/1.1 -> alpn=${h2.alpn} tls=${h2.protocol} authorized=${h2.authorized} cn=${h2.subject}`);
const h1 = await negotiate(['http/1.1']);
console.log(`offer=http/1.1  -> alpn=${h1.alpn}`);
process.exitCode = h2.alpn === 'h2' ? 0 : 1;

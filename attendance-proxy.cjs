const express = require('express');
const http = require('http');
const path = require('path');

const app = express();

app.use(express.static(path.join(__dirname, 'attendance-preview')));

app.use((req, res) => {
  const isAuth =
    req.url.startsWith('/identitytoolkit.googleapis.com/') ||
    req.url.startsWith('/securetoken.googleapis.com/') ||
    req.url.startsWith('/emulator/');

  const targetPort = isAuth ? 9099 : 8081;

  const proxyReq = http.request({
    hostname: '127.0.0.1',
    port: targetPort,
    path: req.url,
    method: req.method,
    headers: {
      ...req.headers,
      host: `127.0.0.1:${targetPort}`
    }
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', err => {
    console.error('Proxy error:', err.message);
    if (!res.headersSent) res.status(502);
    res.end('Local Firebase emulator proxy error');
  });

  req.pipe(proxyReq);
});

http.createServer(app).listen(8080, '0.0.0.0', () => {
  console.log('BENZ GYM attendance proxy listening on port 8080');
});

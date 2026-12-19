const express = require('express');
const http = require('http');

const app = express();

function proxyRequest(targetPort, prefixToStrip = '') {
  return (req, res) => {
    const path = req.url.startsWith(prefixToStrip)
      ? req.url.slice(prefixToStrip.length) || '/'
      : req.url;

    const options = {
      hostname: '127.0.0.1',
      port: targetPort,
      path,
      method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${targetPort}` }
    };

    const upstream = http.request(options, upstreamRes => {
      res.writeHead(upstreamRes.statusCode, upstreamRes.headers);
      upstreamRes.pipe(res);
    });

    upstream.on('error', err => {
      console.error(`Emulator proxy error (${targetPort}):`, err.message);
      if (!res.headersSent) res.status(502).send('Local emulator is unavailable');
      else res.end();
    });

    req.pipe(upstream);
  };
}

app.use('/auth', proxyRequest(9099, '/auth'));

app.use(express.static(__dirname));

app.use((req, res, next) => {
  if (
    req.path.startsWith('/google.firestore.') ||
    req.path.startsWith('/v1/projects/') ||
    req.path.startsWith('/google.firestore.admin.')
  ) {
    return proxyRequest(8081)(req, res);
  }
  res.status(404).send('Preview route not found');
});

http.createServer(app).listen(8082, '0.0.0.0', () => {
  console.log('BENZ GYM local proxy listening on port 8082');
});

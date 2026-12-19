const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');

const app = express();

app.use('/auth', createProxyMiddleware({
  target: 'http://127.0.0.1:9199',
  changeOrigin: true,
  pathRewrite: { '^/auth': '' },
  ws: true
}));

app.use('/firestore', createProxyMiddleware({
  target: 'http://127.0.0.1:8180',
  changeOrigin: true,
  pathRewrite: { '^/firestore': '' },
  ws: true
}));

app.use(express.static('public-staff-management-deploy'));

app.listen(5050, '0.0.0.0', () => {
  console.log('BENZ GYM local proxy listening on port 5050');
});

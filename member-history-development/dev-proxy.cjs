const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PORT = 8080;

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;

  let targetPort = null;

  if (
    pathname.startsWith("/identitytoolkit.googleapis.com/") ||
    pathname.startsWith("/securetoken.googleapis.com/") ||
    pathname.startsWith("/emulator/")
  ) {
    targetPort = 9299;
  } else if (
    pathname.startsWith("/google.firestore.v1.Firestore/") ||
    pathname.startsWith("/google.firestore.admin.v1.FirestoreAdmin/")
  ) {
    targetPort = 8280;
  }

  if (targetPort) {
    const proxyReq = http.request({
      hostname: "127.0.0.1",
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

    proxyReq.on("error", err => {
      console.error("Proxy error:", err.message);
      if (!res.headersSent) res.writeHead(502);
      res.end("Local emulator proxy error");
    });

    req.pipe(proxyReq);
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end("Method not allowed");
  }

  let filePath = path.join(ROOT, decodeURIComponent(pathname));

  if (pathname === "/") {
    filePath = path.join(ROOT, "index.html");
  }

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end("File not found");
    }

    const ext = path.extname(filePath);
    const types = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".json": "application/json",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".svg": "image/svg+xml"
    };

    res.writeHead(200, {
      "Content-Type": types[ext] || "application/octet-stream"
    });

    res.end(req.method === "HEAD" ? undefined : data);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`BENZ GYM development proxy listening on ${PORT}`);
});

import * as http from "http";
import fetch from "node-fetch";

/**
 * HTTP Proxy for Open WebUI
 * Runs in Extension Host (Node.js) - no CORS restrictions
 * Proxies requests to Docker container and adds CORS headers
 */
export class WebUIProxy {
  private server: http.Server | null = null;
  private readonly targetUrl: string;
  readonly port: number;

  constructor(proxyPort: number = 3006, targetPort: number = 3005) {
    this.port = proxyPort;
    this.targetUrl = `http://127.0.0.1:${targetPort}`;
  }

  async start(): Promise<void> {
    if (this.server) {
      console.log(`[WebUIProxy] Already running on port ${this.port}`);
      return;
    }

    return new Promise((resolve, reject) => {
      this.server = http.createServer(async (req, res) => {
        // Add CORS headers
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader(
          "Access-Control-Allow-Methods",
          "GET, POST, PUT, DELETE, OPTIONS, PATCH",
        );
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization, X-Requested-With, pragma, cache-control",
        );
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
        res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");

        // Handle preflight
        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }

        try {
          const targetUrl = `${this.targetUrl}${req.url}`;

          // Collect request body
          const chunks: Buffer[] = [];
          req.on("data", (chunk) => chunks.push(chunk));

          await new Promise<void>((r) => req.on("end", r));
          const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;

          // Forward request
          const proxyRes = await fetch(targetUrl, {
            method: req.method,
            headers: {
              ...Object.fromEntries(
                Object.entries(req.headers)
                  .filter(
                    ([k]) => !["host", "connection"].includes(k.toLowerCase()),
                  )
                  .map(([k, v]) => [
                    k,
                    Array.isArray(v) ? v.join(", ") : v || "",
                  ]),
              ),
            },
            body:
              body && ["POST", "PUT", "PATCH"].includes(req.method || "")
                ? body
                : undefined,
          });

          // Copy response headers (except CORS - we add our own)
          const skipHeaders = ["access-control-", "cross-origin-"];
          proxyRes.headers.forEach((value, key) => {
            if (!skipHeaders.some((s) => key.toLowerCase().startsWith(s))) {
              res.setHeader(key, value);
            }
          });

          res.writeHead(proxyRes.status);

          // Stream response body
          if (proxyRes.body) {
            for await (const chunk of proxyRes.body) {
              res.write(chunk);
            }
          }
          res.end();
        } catch (error: any) {
          console.error(`[WebUIProxy] Error:`, error.message);
          res.writeHead(502);
          res.end(`Proxy Error: ${error.message}`);
        }
      });

      this.server.on("error", (err: any) => {
        if (err.code === "EADDRINUSE") {
          console.log(
            `[WebUIProxy] Port ${this.port} in use, trying ${this.port + 1}`,
          );
          (this as any).port = this.port + 1;
          this.server?.close();
          this.server = null;
          this.start().then(resolve).catch(reject);
        } else {
          reject(err);
        }
      });

      this.server.listen(this.port, "127.0.0.1", () => {
        console.log(
          `[WebUIProxy] Listening on http://127.0.0.1:${this.port} -> ${this.targetUrl}`,
        );
        resolve();
      });
    });
  }

  stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
      console.log(`[WebUIProxy] Stopped`);
    }
  }
}

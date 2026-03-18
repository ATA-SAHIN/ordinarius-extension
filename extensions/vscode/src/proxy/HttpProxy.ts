/**
 * TRUE FABRIC HTTP Proxy Server
 *
 * RFC-2119 Compliance:
 * - Extension Host'ta HTTP server başlatır
 * - Docker Open-WebUI'ye (localhost:8080) proxy yapar
 * - WebView bu proxy üzerinden Open-WebUI'ye erişir
 *
 * Bu çözüm VS Code WebView'ın iframe sandbox kısıtlamalarını bypass eder
 */

import * as http from "http";
import * as https from "https";

export class HttpProxy {
  private static instance: HttpProxy;
  private server: http.Server | null = null;
  private proxyPort: number = 13080; // Unique port for proxy
  private targetHost: string = "localhost";
  private targetPort: number = 8080;

  private constructor() {}

  public static getInstance(): HttpProxy {
    if (!HttpProxy.instance) {
      HttpProxy.instance = new HttpProxy();
    }
    return HttpProxy.instance;
  }

  /**
   * Start the proxy server
   */
  public async start(): Promise<number> {
    if (this.server) {
      console.log("[HttpProxy] Server already running on port", this.proxyPort);
      return this.proxyPort;
    }

    return new Promise((resolve, reject) => {
      this.server = http.createServer((clientReq, clientRes) => {
        this.handleRequest(clientReq, clientRes);
      });

      this.server.on("error", (err: any) => {
        if (err.code === "EADDRINUSE") {
          // Port in use, try next port
          this.proxyPort++;
          this.server?.close();
          this.server = null;
          this.start().then(resolve).catch(reject);
        } else {
          console.error("[HttpProxy] Server error:", err);
          reject(err);
        }
      });

      this.server.listen(this.proxyPort, "127.0.0.1", () => {
        console.log(
          `[HttpProxy] TRUE FABRIC Proxy running on http://127.0.0.1:${this.proxyPort}`,
        );
        console.log(
          `[HttpProxy] Proxying to http://${this.targetHost}:${this.targetPort}`,
        );
        resolve(this.proxyPort);
      });
    });
  }

  /**
   * Handle incoming proxy request
   */
  private handleRequest(
    clientReq: http.IncomingMessage,
    clientRes: http.ServerResponse,
  ): void {
    const options: http.RequestOptions = {
      hostname: this.targetHost,
      port: this.targetPort,
      path: clientReq.url || "/",
      method: clientReq.method,
      headers: {
        ...clientReq.headers,
        host: `${this.targetHost}:${this.targetPort}`,
      },
    };

    // Set host header properly
    (options.headers as Record<string, string>)["host"] =
      `${this.targetHost}:${this.targetPort}`;

    const proxyReq = http.request(options, (proxyRes) => {
      // Add CORS headers to allow WebView access
      const headers: http.OutgoingHttpHeaders = {
        ...proxyRes.headers,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "X-Frame-Options": "ALLOWALL",
        "Content-Security-Policy": "", // Remove CSP to allow embedding
      };

      // Remove headers that might block embedding
      delete headers["x-frame-options"];
      delete headers["content-security-policy"];
      delete headers["x-content-type-options"];

      clientRes.writeHead(proxyRes.statusCode || 200, headers);
      proxyRes.pipe(clientRes);
    });

    proxyReq.on("error", (err) => {
      console.error("[HttpProxy] Proxy request error:", err.message);
      clientRes.writeHead(502, { "Content-Type": "text/plain" });
      clientRes.end(`Proxy Error: ${err.message}`);
    });

    // Forward request body
    clientReq.pipe(proxyReq);
  }

  /**
   * Get the proxy URL for WebView
   */
  public getProxyUrl(): string {
    return `http://127.0.0.1:${this.proxyPort}`;
  }

  /**
   * Stop the proxy server
   */
  public stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
      console.log("[HttpProxy] Server stopped");
    }
  }
}

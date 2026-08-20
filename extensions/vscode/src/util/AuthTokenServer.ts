import * as http from "http";
import { WebSocketServer, WebSocket } from "ws";

export type OpenWebUiAuthOptions = {
  baseUrl: string;
  email: string;
  password: string;
  /** If set, used as Bearer token (skips email/password sign-in). */
  apiKey?: string;
};

/**
 * GOLDEN PATH: Unified Auth Token Server
 * - Single auth source for Continue + Open WebUI
 * - Token stored in SAB for Zero-Copy access
 * - HTTP proxy on port 3001, WebSocket on port 3002
 */
export class AuthTokenServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private port = 3001;
  private wsPort = 3002;
  private webuiUrl: string;
  private adminEmail = "admin@localhost";
  private adminPassword = "";
  private clients: Set<WebSocket> = new Set();
  private cachedToken: string | null = null;
  private tokenExpiry: number = 0;
  private credentialFingerprint = "";
  private static instance: AuthTokenServer | null = null;
  private readonly getAuthOptions: () => Promise<OpenWebUiAuthOptions>;

  /**
   * @param getAuthOptions - Resolves Open WebUI base URL and credentials (settings + Secret Storage).
   */
  constructor(getAuthOptions: () => Promise<OpenWebUiAuthOptions>) {
    this.getAuthOptions = getAuthOptions;
    this.webuiUrl = "http://127.0.0.1:8080";
    AuthTokenServer.instance = this;
  }

  /**
   * Get singleton instance for SAB token sharing
   */
  static getInstance(): AuthTokenServer | null {
    return AuthTokenServer.instance;
  }

  /**
   * Get cached token for SAB injection (used by OpenWebUIWebviewViewProvider)
   */
  getCachedToken(): string | null {
    if (this.cachedToken && Date.now() < this.tokenExpiry) {
      return this.cachedToken;
    }
    return null;
  }

  /** Call after password / settings change so the next request re-signs in. */
  invalidateTokenCache(): void {
    this.cachedToken = null;
    this.tokenExpiry = 0;
    this.credentialFingerprint = "";
  }

  /**
   * Start the auth token server
   */
  async start(): Promise<void> {
    if (this.server) {
      console.log("[AuthTokenServer] Already running");
      return;
    }

    // DISABLED: Auto admin creation - let user signup manually
    // await this.ensureAdminUser();
    console.log("[AuthTokenServer] Starting without auto-admin (manual signup required)");

    this.server = http.createServer(async (req, res) => {
      // CORS headers
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");

      if (req.method === "OPTIONS") {
        res.writeHead(200);
        res.end();
        return;
      }

      if (req.url === "/auth-token" && req.method === "GET") {
        try {
          const token = await this.getAuthToken();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              token,
              email: this.adminEmail,
              openWebUiBaseUrl: this.webuiUrl,
            }),
          );
        } catch (error) {
          console.error("[AuthTokenServer] Error getting token:", error);
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Failed to get auth token" }));
        }
      } else if (req.url === "/models/list" && req.method === "GET") {
        try {
          const token = await this.getAuthToken();
          const response = await fetch(`${this.webuiUrl}/api/v1/models/list`, {
            headers: { Authorization: `Bearer ${token}` },
          });

          if (!response.ok) {
            throw new Error(`Models API failed: ${response.status}`);
          }

          const data = await response.json();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(data));
        } catch (error) {
          console.error("[AuthTokenServer] Error fetching models:", error);
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Failed to fetch models" }));
        }
      } else if (req.url === "/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("OK");
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    // Start WebSocket server
    await this.startWebSocketServer();

    return new Promise((resolve, reject) => {
      this.server!.listen(this.port, "127.0.0.1", () => {
        console.log(
          `[AuthTokenServer] HTTP listening on http://127.0.0.1:${this.port}`,
        );
        console.log(
          `[AuthTokenServer] WebSocket listening on ws://127.0.0.1:${this.wsPort}`,
        );
        resolve();
      });

      this.server!.on("error", (error) => {
        console.error("[AuthTokenServer] Server error:", error);
        reject(error);
      });
    });
  }

  /**
   * Stop the auth token server
   */
  async stop(): Promise<void> {
    // Stop WebSocket server
    if (this.wss) {
      this.clients.forEach((client) => client.close());
      this.wss.close();
      this.wss = null;
      this.clients.clear();
    }

    if (!this.server) {
      return;
    }

    return new Promise((resolve) => {
      this.server!.close(() => {
        console.log("[AuthTokenServer] Stopped");
        this.server = null;
        resolve();
      });
    });
  }

  /**
   * Start WebSocket server for real-time model sync
   */
  private async startWebSocketServer(): Promise<void> {
    this.wss = new WebSocketServer({ port: this.wsPort, host: "127.0.0.1" });

    this.wss.on("connection", (ws: WebSocket) => {
      console.log("[AuthTokenServer] WebSocket client connected");
      this.clients.add(ws);

      ws.on("message", async (message: Buffer) => {
        try {
          const { type, data } = JSON.parse(message.toString());

          if (type === "GET_MODELS") {
            const token = await this.getAuthToken();
            const response = await fetch(
              `${this.webuiUrl}/api/v1/models/list`,
              {
                headers: { Authorization: `Bearer ${token}` },
              },
            );

            if (response.ok) {
              const models = await response.json();
              ws.send(JSON.stringify({ type: "MODELS_LIST", data: models }));
            }
          } else if (type === "MODEL_CHANGED") {
            // Broadcast to all clients
            this.broadcastModelChange();
          }
        } catch (error) {
          console.error("[AuthTokenServer] WebSocket message error:", error);
        }
      });

      ws.on("close", () => {
        console.log("[AuthTokenServer] WebSocket client disconnected");
        this.clients.delete(ws);
      });

      ws.on("error", (error) => {
        console.error("[AuthTokenServer] WebSocket error:", error);
        this.clients.delete(ws);
      });
    });
  }

  /**
   * Broadcast model change to all connected clients
   */
  private broadcastModelChange(): void {
    const message = JSON.stringify({ type: "MODEL_CHANGED" });
    this.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    });
  }

  /**
   * Ensure admin user exists in Open WebUI
   * Note: If signup is disabled, we skip user creation and rely on existing user
   */
  private async ensureAdminUser(): Promise<void> {
    try {
      // Try to signin first - if success, user exists
      const signinResponse = await fetch(
        `${this.webuiUrl}/api/v1/auths/signin`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: this.adminEmail,
            password: this.adminPassword,
          }),
        },
      );

      if (signinResponse.ok) {
        const data = await signinResponse.json();
        this.cachedToken = data.token;
        this.tokenExpiry = Date.now() + 3600000;
        console.log("[AuthTokenServer] Signed in with existing user");
        return;
      }

      // User doesn't exist or wrong password - try signup
      console.log("[AuthTokenServer] Attempting to create admin user...");
      const signupResponse = await fetch(
        `${this.webuiUrl}/api/v1/auths/signup`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Admin",
            email: this.adminEmail,
            password: this.adminPassword,
          }),
        },
      );

      if (signupResponse.ok) {
        const data = await signupResponse.json();
        this.cachedToken = data.token;
        this.tokenExpiry = Date.now() + 3600000;
        console.log("[AuthTokenServer] Admin user created and signed in");
      } else {
        // Signup disabled or other error - this is OK if user already exists
        console.log("[AuthTokenServer] Signup not available - will authenticate on demand");
      }
    } catch (error) {
      // Backend not ready yet - will retry on first request
      console.log("[AuthTokenServer] Backend not ready, will authenticate on demand");
    }
  }

  /**
   * Get auth token by signing in (with caching for SAB sharing)
   */
  private async getAuthToken(): Promise<string> {
    const opts = await this.getAuthOptions();
    const fp = `${opts.baseUrl}|${opts.email}|${opts.password}|${opts.apiKey ?? ""}`;
    if (fp !== this.credentialFingerprint) {
      this.invalidateTokenCache();
      this.credentialFingerprint = fp;
    }

    this.webuiUrl = opts.baseUrl.replace(/\/$/, "");
    this.adminEmail = opts.email;
    this.adminPassword = opts.password;

    // Return cached token if still valid (1 hour expiry)
    if (this.cachedToken && Date.now() < this.tokenExpiry) {
      return this.cachedToken;
    }

    const apiKey = opts.apiKey?.trim();
    if (apiKey) {
      this.cachedToken = apiKey;
      this.tokenExpiry = Date.now() + 3600000;
      this.broadcastTokenUpdate(apiKey);
      return apiKey;
    }

    if (!opts.password?.trim()) {
      throw new Error(
        "Open WebUI auth: set `ordinarius.openWebUiApiKey`, or `ordinarius.openWebUiPassword` / **Ordinarius: Set Open WebUI Password**, or sign-in via email+password in settings.",
      );
    }

    const response = await fetch(`${this.webuiUrl}/api/v1/auths/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: this.adminEmail,
        password: this.adminPassword,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `Signin failed (${response.status}): ${body.slice(0, 500)}. Check ordinarius.openWebUiBaseUrl / email / password match your Open WebUI account.`,
      );
    }

    const data = await response.json();
    
    // Cache token for 1 hour (SAB will share this)
    this.cachedToken = data.token;
    this.tokenExpiry = Date.now() + 3600000; // 1 hour
    
    // Broadcast token update to all WebSocket clients
    this.broadcastTokenUpdate(data.token);
    
    return data.token;
  }

  /**
   * Broadcast token update to all connected clients (for SAB sync)
   */
  private broadcastTokenUpdate(token: string): void {
    const message = JSON.stringify({ 
      type: "AUTH_TOKEN_UPDATE", 
      data: { token, email: this.adminEmail } 
    });
    this.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    });
  }
}

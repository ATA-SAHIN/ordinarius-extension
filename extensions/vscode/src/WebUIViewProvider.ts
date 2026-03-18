import * as vscode from "vscode";
import { WebUIProxy } from "./util/WebUIProxy";
import { buildIframeCSP } from "./util/csp";
import { getNonce } from "./util/vscode";

export class WebUIViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "continue.webuiView";
  private static proxy: WebUIProxy | null = null;
  private static proxyStarted = false;

  constructor(private readonly _extensionUri: vscode.Uri) {}

  /**
   * Start the proxy server (call once during activation)
   */
  public static async startProxy(): Promise<number> {
    if (!WebUIViewProvider.proxy) {
      WebUIViewProvider.proxy = new WebUIProxy(3006, 3005);
    }
    if (!WebUIViewProvider.proxyStarted) {
      await WebUIViewProvider.proxy.start();
      WebUIViewProvider.proxyStarted = true;
    }
    return WebUIViewProvider.proxy.port;
  }

  public static stopProxy(): void {
    if (WebUIViewProvider.proxy) {
      WebUIViewProvider.proxy.stop();
      WebUIViewProvider.proxyStarted = false;
    }
  }

  public async resolveWebviewView(
    webviewView: vscode.WebviewView,
    context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    // Ensure proxy is running
    const proxyPort = await WebUIViewProvider.startProxy();
    const proxyUrl = `http://127.0.0.1:${proxyPort}`;

    console.log(`[WebUI] Using proxy at ${proxyUrl}`);

    // Direct iframe to proxy (which adds CORS headers)
    webviewView.webview.html = this._getIframeHtml(proxyUrl);
  }

  private _getIframeHtml(proxyUrl: string) {
    const nonce = getNonce();
    const cspHeader = buildIframeCSP(nonce, [
      proxyUrl,
      "http://127.0.0.1:*",
      "http://localhost:*",
    ]);

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval' data: blob:; style-src * 'unsafe-inline' 'unsafe-eval' data: blob:; img-src * data: blob:; font-src * data: blob:; connect-src * ws: wss: data: blob:; frame-src * blob:; worker-src * blob:; child-src * blob:;">
    <style nonce="${nonce}">
        html, body { margin: 0; padding: 0; width: 100%; height: 100vh; overflow: hidden; background: #0a0a0a; }
        iframe { width: 100%; height: 100%; border: none; }
        .loading { 
            display: flex; flex-direction: column; align-items: center; justify-content: center; 
            height: 100vh; color: #888; font-family: system-ui; 
        }
        .spinner { width: 32px; height: 32px; border: 3px solid #333; border-top-color: #3b82f6; 
            border-radius: 50%; animation: spin 1s linear infinite; margin-bottom: 16px; }
        @keyframes spin { to { transform: rotate(360deg); } }
    </style>
</head>
<body>
    <div class="loading" id="loading">
        <div class="spinner"></div>
        <div>Loading Open WebUI...</div>
    </div>
    <iframe id="webui" src="${proxyUrl}" 
        allow="clipboard-read; clipboard-write"></iframe>
    <script nonce="${nonce}">
        document.getElementById('webui').addEventListener('load', function() {
            document.getElementById('loading').style.display = 'none';
        });
    </script>
</body>
</html>`;
  }
}

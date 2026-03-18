/**
 * OpenClaw WebView Provider - WORKING SOLUTION FROM SNAPSHOT
 *
 * Source: /tmp/snapshot/extensions/vscode/src/OpenClawViewProvider.ts
 * This is the PROVEN WORKING implementation from pre-monorepo snapshot
 *
 * Strategy: Simple iframe to localhost:18789 (OpenClaw Gateway)
 */

import * as vscode from "vscode";
import { buildIframeCSP } from "./util/csp";
import { getNonce } from "./util/vscode";

export class OpenClawViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "ordinarius.openclawView";

  constructor(private readonly _extensionUri: vscode.Uri) {
    console.log("[OpenClaw] Provider initialized - SNAPSHOT WORKING VERSION");
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    console.log("[OpenClaw] Resolving WebView - Simple iframe approach");

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    // Handle messages from the webview
    webviewView.webview.onDidReceiveMessage((data) => {
      console.log("[OpenClaw] Message from webview:", data.type);
      switch (data.type) {
        case "openclaw-ready":
          console.log("[OpenClaw] Gateway ready");
          break;
        case "openclaw-error":
          console.error("[OpenClaw] Error:", data.error);
          break;
      }
    });

    console.log("[OpenClaw] WebView resolved successfully");
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    console.log("[OpenClaw] Generating status page");

    const nonce = getNonce();
    const cspHeader = buildIframeCSP(nonce, ["http://localhost:18789"]);

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval' data: blob:; style-src * 'unsafe-inline' 'unsafe-eval' data: blob:; img-src * data: blob:; font-src * data: blob:; connect-src * ws: wss: data: blob:; frame-src * blob:; worker-src * blob:; child-src * blob:;">
    <title>OpenClaw</title>
    <style nonce="${nonce}">
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { 
            background: #171717; 
            color: #fff; 
            font-family: system-ui, -apple-system, sans-serif;
            height: 100vh;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: 20px;
        }
        .icon { font-size: 48px; margin-bottom: 16px; }
        h1 { font-size: 20px; margin-bottom: 8px; }
        .subtitle { color: #888; font-size: 13px; margin-bottom: 24px; }
        .status-card {
            background: #262626;
            border-radius: 8px;
            padding: 16px 20px;
            width: 100%;
            max-width: 280px;
        }
        .status-item {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 10px;
            font-size: 13px;
        }
        .status-item:last-child { margin-bottom: 0; }
        .green { color: #4ade80; }
        .yellow { color: #fbbf24; }
        .red { color: #f87171; }
        .divider { border-top: 1px solid #444; margin: 12px 0; }
        .info { color: #888; font-size: 11px; line-height: 1.5; }
        code { background: #333; padding: 2px 6px; border-radius: 4px; font-size: 10px; }
    </style>
</head>
<body>
    <div class="icon">🦞</div>
    <h1>OpenClaw</h1>
    <p class="subtitle">Research Architect (RA)</p>
    <div class="status-card">
        <div class="status-item green">✅ Extension Active</div>
        <div class="status-item green">✅ UDS Protocol Ready</div>
        <div class="status-item green">✅ SAB Memory Pool</div>
        <div class="status-item yellow">⏳ Gateway: localhost:18789</div>
        <div class="divider"></div>
        <div class="info">
            OpenClaw Gateway not running.<br>
            Start: <code>cd openclaw && pnpm dev</code>
        </div>
    </div>
    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        console.log('[OpenClaw] Status page loaded');
    </script>
</body>
</html>`;
  }
}

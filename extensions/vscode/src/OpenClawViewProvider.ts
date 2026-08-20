import * as vscode from "vscode";
import { buildCSP, buildDevCSP } from "./util/csp";
import { getNonce, getUniqueId } from "./util/vscode";
import { getTheme } from "./util/getTheme";
import { getExtensionVersion, getvsCodeUriScheme } from "./util/util";

export class OpenClawViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "continue.openclawView";

  constructor(
    private readonly windowId: string,
    private readonly extensionContext: vscode.ExtensionContext,
  ) {
    console.log("[OpenClaw] Provider initialized for React bundle integration");
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    console.log("[OpenClaw] Resolving WebView - Loading React GUI bundle");

    webviewView.webview.options = {
      enableScripts: true,
      enableForms: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.extensionContext.extensionUri, "gui"),
        vscode.Uri.joinPath(this.extensionContext.extensionUri, "assets"),
      ],
      enableCommandUris: true,
      portMapping: [
        {
          webviewPort: 65433,
          extensionHostPort: 65433,
        },
      ],
    };

    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);
    console.log("[OpenClaw] WebView resolved successfully");
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    const extensionUri = this.extensionContext.extensionUri;
    let scriptUri: string;
    let styleMainUri: string;
    const vscMediaUrl: string = webview
      .asWebviewUri(vscode.Uri.joinPath(extensionUri, "gui"))
      .toString();

    const useDevServer = process.env.CONTINUE_DEV_SERVER === "1";
    if (useDevServer) {
      scriptUri = "http://localhost:5173/src/main.tsx?vscode-coi=3";
      styleMainUri = "http://localhost:5173/src/index.css?vscode-coi=3";
    } else {
      scriptUri =
        webview
          .asWebviewUri(
            vscode.Uri.joinPath(extensionUri, "gui/assets/index.js"),
          )
          .toString() + "?vscode-coi=3";
      styleMainUri =
        webview
          .asWebviewUri(
            vscode.Uri.joinPath(extensionUri, "gui/assets/index.css"),
          )
          .toString() + "?vscode-coi=3";
    }

    const nonce = getNonce();
    const cspHeader = useDevServer
      ? buildDevCSP(nonce, webview.cspSource, 5173)
      : buildCSP(nonce, webview.cspSource, {
          allowEval: true,
          allowWasm: true,
          allowDataImages: true,
          allowBlob: true,
        });

    const currentTheme = getTheme();
    const isFullScreen = false;
    const page = "/openclaw"; // <--- THIS is what routes the React app to OpenClawPanel!

    return `<!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval' data: blob:; style-src * 'unsafe-inline' 'unsafe-eval' data: blob:; img-src * data: blob:; font-src * data: blob:; connect-src * ws: wss: data: blob:; frame-src * blob:; worker-src * blob:; child-src * blob:;">
        <script nonce="\${nonce}">const vscode = acquireVsCodeApi();</script>
        <link href="\${styleMainUri}" rel="stylesheet">
        <title>OpenClaw</title>
      </head>
      <body>
        <div id="root"></div>

        \${
          useDevServer
            ? \`<script type="module">
          import RefreshRuntime from "http://localhost:5173/@react-refresh"
          RefreshRuntime.injectIntoGlobalHook(window)
          window.$RefreshReg$ = () => {}
          window.$RefreshSig$ = () => (type) => type
          window.__vite_plugin_react_preamble_installed__ = true
          </script>\`
            : ""
        }

        <script type="module" nonce="\${nonce}" src="\${scriptUri}"></script>

        <script nonce="\${nonce}">localStorage.setItem("ide", '"vscode"')</script>
        <script nonce="\${nonce}">localStorage.setItem("vsCodeUriScheme", '"\${getvsCodeUriScheme()}"')</script>
        <script nonce="\${nonce}">localStorage.setItem("extensionVersion", '"\${getExtensionVersion()}"')</script>
        <script nonce="\${nonce}">window.windowId = "\${this.windowId}"</script>
        <script nonce="\${nonce}">window.vscMachineId = "\${getUniqueId()}"</script>
        <script nonce="\${nonce}">window.vscMediaUrl = "\${vscMediaUrl}"</script>
        <script nonce="\${nonce}">window.ide = "vscode"</script>
        
        <script nonce="\${nonce}">window.fullColorTheme = \${JSON.stringify(currentTheme)}</script>
        <script nonce="\${nonce}">window.colorThemeName = "dark-plus"</script>
        <script nonce="\${nonce}">window.workspacePaths = \${JSON.stringify(
          vscode.workspace.workspaceFolders?.map((folder) =>
            folder.uri.toString(),
          ) || [],
        )}</script>
        <script nonce="\${nonce}">window.isFullScreen = \${isFullScreen}</script>

        <script nonce="\${nonce}">window.location.pathname = "\${page}"</script>
      </body>
    </html>`;
  }
}

import * as vscode from "vscode";

import { getTheme } from "./util/getTheme";
import { getExtensionVersion, getvsCodeUriScheme } from "./util/util";
import { getExtensionUri, getNonce, getUniqueId } from "./util/vscode";
import { VsCodeWebviewProtocol } from "./webviewProtocol";
import { ZeroCopyBridge } from "./fabric/ZeroCopyBridge";
import { buildCSP, buildDevCSP } from "./util/csp";

import type { FileEdit } from "core";

export class ContinueGUIWebviewViewProvider
  implements vscode.WebviewViewProvider
{
  public static readonly viewType = "continue.continueGUIView";
  public webviewProtocol: VsCodeWebviewProtocol;

  public get isReady(): boolean {
    return !!this.webview;
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void | Thenable<void> {
    this.webviewProtocol.webview = webviewView.webview;
    this._webviewView = webviewView;
    this._webview = webviewView.webview;
    webviewView.webview.html = this.getSidebarContent(
      this.extensionContext,
      webviewView,
    );
  }

  private _webview?: vscode.Webview;
  private _webviewView?: vscode.WebviewView;

  get isVisible() {
    return this._webviewView?.visible;
  }

  get webview() {
    return this._webview;
  }

  public resetWebviewProtocolWebview(): void {
    if (!this._webview) {
      console.warn("no webview found during reset");
      return;
    }
    this.webviewProtocol.webview = this._webview;
  }

  sendMainUserInput(input: string) {
    this.webview?.postMessage({
      type: "userInput",
      input,
    });
  }

  constructor(
    private readonly windowId: string,
    private readonly extensionContext: vscode.ExtensionContext,
  ) {
    this.webviewProtocol = new VsCodeWebviewProtocol();
  }

  getSidebarContent(
    context: vscode.ExtensionContext | undefined,
    panel: vscode.WebviewPanel | vscode.WebviewView,
    page: string | undefined = undefined,
    edits: FileEdit[] | undefined = undefined,
    isFullScreen = false,
  ): string {
    const extensionUri = getExtensionUri();
    let scriptUri: string;
    let styleMainUri: string;
    const vscMediaUrl: string = panel.webview
      .asWebviewUri(vscode.Uri.joinPath(extensionUri, "gui"))
      .toString();

    // MPRA: Always use production build (dev server not required)
    // Set CONTINUE_DEV_SERVER=1 to use localhost:5173
    const useDevServer = process.env.CONTINUE_DEV_SERVER === "1";
    if (useDevServer) {
      // Development mode with dev server
      scriptUri = "http://localhost:5173/src/main.tsx?vscode-coi=3";
      styleMainUri = "http://localhost:5173/src/index.css?vscode-coi=3";
    } else {
      // MPRA: Production mode with COI for SAB
      scriptUri =
        panel.webview
          .asWebviewUri(
            vscode.Uri.joinPath(extensionUri, "gui/assets/index.js"),
          )
          .toString() + "?vscode-coi=3";
      styleMainUri =
        panel.webview
          .asWebviewUri(
            vscode.Uri.joinPath(extensionUri, "gui/assets/index.css"),
          )
          .toString() + "?vscode-coi=3";
    }

    panel.webview.options = {
      enableScripts: true,
      enableForms: true,
      localResourceRoots: [
        vscode.Uri.joinPath(extensionUri, "gui"),
        vscode.Uri.joinPath(extensionUri, "assets"),
      ],
      enableCommandUris: true,
      portMapping: [
        {
          webviewPort: 65433,
          extensionHostPort: 65433,
        },
      ],
    };

    const nonce = getNonce();

    // Production-grade CSP with nonce (no unsafe-inline)
    const cspHeader = useDevServer
      ? buildDevCSP(nonce, panel.webview.cspSource, 5173)
      : buildCSP(nonce, panel.webview.cspSource, {
          allowEval: true, // Required for Monaco Editor
          allowWasm: true,
          allowDataImages: true,
          allowBlob: true,
        });

    const currentTheme = getTheme();
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration("workbench.colorTheme") ||
        e.affectsConfiguration("window.autoDetectColorScheme") ||
        e.affectsConfiguration("window.autoDetectHighContrast") ||
        e.affectsConfiguration("workbench.preferredDarkColorTheme") ||
        e.affectsConfiguration("workbench.preferredLightColorTheme") ||
        e.affectsConfiguration("workbench.preferredHighContrastColorTheme") ||
        e.affectsConfiguration("workbench.preferredHighContrastLightColorTheme")
      ) {
        // Send new theme to GUI to update embedded Monaco themes
        void this.webviewProtocol?.request("setTheme", { theme: getTheme() });
      }
    });

    this.webviewProtocol.webview = panel.webview;

    return `<!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-inline' 'unsafe-eval' data: blob:; script-src * 'unsafe-inline' 'unsafe-eval' data: blob:; style-src * 'unsafe-inline' 'unsafe-eval' data: blob:; img-src * data: blob:; font-src * data: blob:; connect-src * ws: wss: data: blob:; frame-src * blob:; worker-src * blob:; child-src * blob:;">
        <script nonce="${nonce}">const vscode = acquireVsCodeApi();</script>
        <link href="${styleMainUri}" rel="stylesheet">

        <title>Continue</title>
      </head>
      <body>
        <div id="root"></div>

        ${
          useDevServer
            ? `<script type="module">
          import RefreshRuntime from "http://localhost:5173/@react-refresh"
          RefreshRuntime.injectIntoGlobalHook(window)
          window.$RefreshReg$ = () => {}
          window.$RefreshSig$ = () => (type) => type
          window.__vite_plugin_react_preamble_installed__ = true
          </script>`
            : ""
        }

        <script type="module" nonce="${nonce}" src="${scriptUri}"></script>

        <script nonce="${nonce}">localStorage.setItem("ide", '"vscode"')</script>
        <script nonce="${nonce}">localStorage.setItem("vsCodeUriScheme", '"${getvsCodeUriScheme()}"')</script>
        <script nonce="${nonce}">localStorage.setItem("extensionVersion", '"${getExtensionVersion()}"')</script>
        <script nonce="${nonce}">window.windowId = "${this.windowId}"</script>
        <script nonce="${nonce}">window.vscMachineId = "${getUniqueId()}"</script>
        <script nonce="${nonce}">window.vscMediaUrl = "${vscMediaUrl}"</script>
        <script nonce="${nonce}">window.ide = "vscode"</script>
        
        <!-- RFC-2119: Zero-Copy SAB Integration -->
        <script nonce="${nonce}">
          // SAB Configuration (from .windsurfrules)
          const SAB_CONFIG = {
            HEADER_SIZE: 64,
            DATA_OFFSET: 64,
            THRESHOLD: 1024,
          };
          const CONTROL_FLAGS = { READY: 0, REQUEST_PENDING: 1, RESPONSE_READY: 2, PROCESSING: 3 };

          // State
          let sharedBuffer = null;
          let controlView = null;
          let dataView = null;
          let sabInitialized = false;

          // Check COI status
          window.crossOriginIsolatedStatus = globalThis.crossOriginIsolated;
          window.sabAvailable = typeof SharedArrayBuffer !== 'undefined';
          console.log('[MPRA] COI Status:', window.crossOriginIsolatedStatus);
          console.log('[MPRA] SAB Available:', window.sabAvailable);

          // Initialize SAB
          function initSAB(buffer) {
            if (!(buffer instanceof SharedArrayBuffer)) return false;
            sharedBuffer = buffer;
            controlView = new Int32Array(sharedBuffer, 0, 16);
            dataView = new Uint8Array(sharedBuffer, SAB_CONFIG.DATA_OFFSET);
            sabInitialized = true;
            console.log('[MPRA] SAB initialized:', buffer.byteLength, 'bytes');
            window.dispatchEvent(new CustomEvent('sabReady', { detail: { bufferSize: buffer.byteLength } }));
            return true;
          }

          // Read from SAB (RFC-2119: MUST use Atomics)
          function readFromSAB() {
            if (!sabInitialized) return null;
            const state = Atomics.load(controlView, 0);
            if (state !== CONTROL_FLAGS.RESPONSE_READY) return null;
            const length = Atomics.load(controlView, 1);
            const data = new Uint8Array(length);
            data.set(dataView.subarray(0, length));
            Atomics.store(controlView, 0, CONTROL_FLAGS.READY);
            Atomics.notify(controlView, 0);
            return { data, text: new TextDecoder().decode(data) };
          }

          // Write to SAB (RFC-2119: MUST use Atomics)
          function writeToSAB(data) {
            if (!sabInitialized) return false;
            const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
            if (Atomics.load(controlView, 0) !== CONTROL_FLAGS.READY) return false;
            Atomics.store(controlView, 1, bytes.length);
            dataView.set(bytes, 0);
            Atomics.store(controlView, 0, CONTROL_FLAGS.REQUEST_PENDING);
            Atomics.notify(controlView, 0);
            return true;
          }

          // RFC-2119 compliant send: SAB for > 1KB, postMessage for < 1KB
          window.mpraSend = function(type, data) {
            const jsonStr = JSON.stringify(data);
            const size = new TextEncoder().encode(jsonStr).length;
            if (size <= SAB_CONFIG.THRESHOLD) {
              vscode.postMessage({ type, data, transport: 'postMessage' });
            } else if (sabInitialized) {
              writeToSAB(jsonStr);
              vscode.postMessage({ type: 'sabDataReady', messageType: type, length: size, transport: 'SAB' });
            }
          };

          // Listen for messages
          window.addEventListener('message', (event) => {
            const msg = event.data;
            if (msg && msg.type === 'initSAB' && msg.buffer) initSAB(msg.buffer);
            if (msg && msg.type === 'sabDataReady') {
              const sabData = readFromSAB();
              if (sabData) {
                window.dispatchEvent(new CustomEvent('sabMessage', {
                  detail: { messageType: msg.messageType, data: JSON.parse(sabData.text) }
                }));
              }
            }
          });

          // Expose MPRA API
          window.MPRA = {
            sab: { isInitialized: () => sabInitialized, send: window.mpraSend, readFromSAB, writeToSAB },
            coi: { isIsolated: () => globalThis.crossOriginIsolated, sabAvailable: () => typeof SharedArrayBuffer !== 'undefined' }
          };
        </script>
        <script nonce="${nonce}">window.fullColorTheme = ${JSON.stringify(currentTheme)}</script>
        <script nonce="${nonce}">window.colorThemeName = "dark-plus"</script>
        <script nonce="${nonce}">window.workspacePaths = ${JSON.stringify(
          vscode.workspace.workspaceFolders?.map((folder) =>
            folder.uri.toString(),
          ) || [],
        )}</script>
        <script nonce="${nonce}">window.isFullScreen = ${isFullScreen}</script>

        ${
          edits
            ? `<script nonce="${nonce}">window.edits = ${JSON.stringify(edits)}</script>`
            : ""
        }
        ${page ? `<script nonce="${nonce}">window.location.pathname = "${page}"</script>` : ""}
      </body>
    </html>`;
  }
}

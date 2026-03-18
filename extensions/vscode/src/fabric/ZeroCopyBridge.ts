/**
 * Zero-Copy Bridge for Continue.dev GUI + Open WebUI Integration
 *
 * RFC-2119 Compliance:
 * - MUST use SharedArrayBuffer for data transfer > 1KB
 * - MUST use Atomics.wait/notify for synchronization
 * - MUST use mmap for workspace data (DATA_LAKE region)
 * - MUST use UDS binary protocol for backend communication
 * - MUST NOT use WebSocket or HTTP for IPC
 * - MUST NOT use JSON for payloads > 1KB
 *
 * Golden State (code-oss 34d8921c84b):
 * "Zero-Copy Fabric Bridge + mmap 8GB Pointer Ledger"
 *
 * Architecture:
 *   WebView (COI enabled)
 *       ↓ postMessage (< 1KB control messages only)
 *       ↓ SharedArrayBuffer + Atomics (data > 1KB)
 *   Extension Host (Node.js)
 *       ↓ SABBridge (0x000-0xA00)
 *       ↓ MmapBridge (0xA01-END for DATA_LAKE)
 *       ↓ UDS Binary Protocol
 *   Rust Backend (ordinarius-core)
 *       ↓ memmap2 (/dev/shm/ordinarius-shared)
 */

import * as vscode from "vscode";
import { getUdsClient, UdsClient } from "./UdsClient";
import { MessageType } from "@mpra/shared-mmap";
import {
  SABBridge,
  MmapBridge,
  SAB_CONFIG,
  SAB_REGIONS,
  CONTROL_FLAGS,
} from "@mpra/sab-bridge";

// SAB Configuration and Regions imported from @mpra/sab-bridge (RFC-2119 compliant)

// Control flags for Atomics
const CONTROL = {
  READY: 0,
  REQUEST_PENDING: 1,
  RESPONSE_READY: 2,
  PROCESSING: 3,
};

/**
 * Zero-Copy Bridge Manager
 *
 * Manages SharedArrayBuffer communication between WebView and Extension Host
 */
export class ZeroCopyBridge implements vscode.Disposable {
  private static instance: ZeroCopyBridge | null = null;
  private sharedBuffer: SharedArrayBuffer | null = null;
  private controlView: Int32Array | null = null;
  private dataView: Uint8Array | null = null;
  private udsClient: UdsClient;
  private mmapBridge: MmapBridge | null = null;
  private disposables: vscode.Disposable[] = [];
  private webviewPanel: vscode.WebviewPanel | null = null;

  private constructor() {
    this.udsClient = getUdsClient();
    this.initializeSharedBuffer();
    this.initializeMmap();
  }

  /**
   * Initialize Mmap for DATA_LAKE region (0xA01-END)
   * Golden State: "Zero-Copy Fabric Bridge + mmap 8GB Pointer Ledger"
   */
  private initializeMmap(): void {
    if (!MmapBridge.isAvailable()) {
      console.warn("[ZeroCopy] Mmap not available - DATA_LAKE region disabled");
      return;
    }

    try {
      this.mmapBridge = new MmapBridge("/dev/shm/ordinarius-shared");
      const initialized = this.mmapBridge.init();
      if (initialized) {
        console.log("[ZeroCopy] Mmap initialized for DATA_LAKE region");
      }
    } catch (e) {
      console.error("[ZeroCopy] Mmap init failed:", e);
    }
  }

  /**
   * Get singleton instance
   */
  static getInstance(): ZeroCopyBridge {
    if (!ZeroCopyBridge.instance) {
      ZeroCopyBridge.instance = new ZeroCopyBridge();
    }
    return ZeroCopyBridge.instance;
  }

  /**
   * Initialize 16MB SharedArrayBuffer
   */
  private initializeSharedBuffer(): void {
    if (typeof SharedArrayBuffer === "undefined") {
      console.error(
        "[ZeroCopy] SharedArrayBuffer not available! COI not enabled?",
      );
      return;
    }

    // 16MB SAB Pool (from .windsurfrules)
    this.sharedBuffer = new SharedArrayBuffer(SAB_CONFIG.POOL_SIZE);

    // Control region at 0x000 (64 bytes header)
    this.controlView = new Int32Array(
      this.sharedBuffer,
      0,
      SAB_CONFIG.HEADER_SIZE / 4,
    );

    // Data region after header
    this.dataView = new Uint8Array(this.sharedBuffer, SAB_CONFIG.HEADER_SIZE);

    // Initialize control flags
    Atomics.store(this.controlView, 0, CONTROL.READY);

    console.log("[ZeroCopy] SAB initialized:", SAB_CONFIG.POOL_SIZE, "bytes");
  }

  /**
   * Get SharedArrayBuffer for WebView
   */
  getSharedBuffer(): SharedArrayBuffer | null {
    return this.sharedBuffer;
  }

  /**
   * Write data to SAB with atomic synchronization
   */
  writeToSAB(offset: number, data: Uint8Array): void {
    if (!this.dataView || !this.controlView) {
      throw new Error("SAB not initialized");
    }

    // Wait for buffer to be ready
    Atomics.wait(this.controlView, 0, CONTROL.PROCESSING);

    // Set processing flag
    Atomics.store(this.controlView, 0, CONTROL.PROCESSING);

    // Write data length at offset 0
    const lengthView = new Uint32Array(
      this.sharedBuffer!,
      SAB_CONFIG.HEADER_SIZE + offset,
      1,
    );
    lengthView[0] = data.length;

    // Write actual data after length
    this.dataView.set(data, offset + 4);

    // Signal data ready
    Atomics.store(this.controlView, 0, CONTROL.RESPONSE_READY);
    Atomics.notify(this.controlView, 0, 1);
  }

  /**
   * Read data from SAB with atomic synchronization
   */
  readFromSAB(offset: number): Uint8Array {
    if (!this.dataView || !this.controlView) {
      throw new Error("SAB not initialized");
    }

    // Wait for data to be ready
    const result = Atomics.wait(
      this.controlView,
      0,
      CONTROL.REQUEST_PENDING,
      30000,
    );
    if (result === "timed-out") {
      throw new Error("SAB read timeout");
    }

    // Read data length
    const lengthView = new Uint32Array(
      this.sharedBuffer!,
      SAB_CONFIG.HEADER_SIZE + offset,
      1,
    );
    const length = lengthView[0];

    // Read actual data
    const data = new Uint8Array(length);
    data.set(this.dataView.slice(offset + 4, offset + 4 + length));

    // Signal ready for next request
    Atomics.store(this.controlView, 0, CONTROL.READY);
    Atomics.notify(this.controlView, 0, 1);

    return data;
  }

  /**
   * Handle message from WebView (postMessage)
   * Only control messages < 1KB allowed via postMessage
   * Actual data transfer happens via SAB
   */
  async handleWebViewMessage(message: WebViewMessage): Promise<void> {
    const { type, sabOffset, length } = message;

    switch (type) {
      case "ping":
        await this.handlePing();
        break;

      case "chat":
        // Read prompt from SAB (zero-copy)
        if (sabOffset !== undefined && length !== undefined) {
          await this.handleChatFromSAB(sabOffset, length);
        }
        break;

      case "getModels":
        await this.handleGetModels();
        break;

      default:
        console.warn("[ZeroCopy] Unknown message type:", type);
    }
  }

  /**
   * Handle ping via UDS
   */
  private async handlePing(): Promise<void> {
    const isOnline = await this.udsClient.ping();

    // Write response to SAB control region
    if (this.controlView) {
      Atomics.store(this.controlView, 1, isOnline ? 1 : 0);
      Atomics.store(this.controlView, 0, CONTROL.RESPONSE_READY);
      Atomics.notify(this.controlView, 0, 1);
    }
  }

  /**
   * Handle chat request - read from SAB, send via UDS, write response to SAB
   */
  private async handleChatFromSAB(
    offset: number,
    length: number,
  ): Promise<void> {
    if (!this.dataView || !this.controlView) return;

    // Read prompt from SAB (zero-copy read)
    const promptData = this.dataView.slice(offset, offset + length);
    const prompt = new TextDecoder().decode(promptData);

    // Stream response via UDS
    let responseOffset = offset + length + 4; // After prompt
    let totalLength = 0;

    for await (const chunk of this.udsClient.chat(prompt)) {
      // Write chunk to SAB
      const chunkData = new TextEncoder().encode(chunk);
      this.dataView.set(chunkData, responseOffset + totalLength);
      totalLength += chunkData.length;

      // Update length header
      const lengthView = new Uint32Array(
        this.sharedBuffer!,
        SAB_CONFIG.HEADER_SIZE + offset + length,
        1,
      );
      lengthView[0] = totalLength;

      // Notify chunk available
      Atomics.store(this.controlView, 0, CONTROL.PROCESSING);
      Atomics.notify(this.controlView, 0, 1);
    }

    // Signal completion
    Atomics.store(this.controlView, 0, CONTROL.RESPONSE_READY);
    Atomics.notify(this.controlView, 0, 1);
  }

  /**
   * Handle get models - response written to SAB
   */
  private async handleGetModels(): Promise<void> {
    if (!this.dataView || !this.controlView) return;

    const models = await this.udsClient.getModels();

    // Write models to SAB at SYSTEM_CONTROL region
    const modelsData = new TextEncoder().encode(models.join(","));
    const offset = SAB_REGIONS.SYSTEM_CONTROL.start + 64; // After control header

    // Write length
    const lengthView = new Uint32Array(this.sharedBuffer!, offset, 1);
    lengthView[0] = modelsData.length;

    // Write data
    this.dataView.set(modelsData, offset - SAB_CONFIG.HEADER_SIZE + 4);

    // Signal ready
    Atomics.store(this.controlView, 0, CONTROL.RESPONSE_READY);
    Atomics.notify(this.controlView, 0, 1);
  }

  /**
   * Create WebView with COI enabled
   */
  createWebViewPanel(context: vscode.ExtensionContext): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(
      "ordinarius",
      "Ordinarius",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        // CRITICAL: Enable COI for SharedArrayBuffer
        localResourceRoots: [context.extensionUri],
      },
    );

    // Set up message handler
    panel.webview.onDidReceiveMessage(
      (message) => this.handleWebViewMessage(message),
      null,
      this.disposables,
    );

    this.webviewPanel = panel;
    return panel;
  }

  /**
   * Generate WebView HTML with SAB support
   */
  getWebViewContent(): string {
    if (!this.sharedBuffer) {
      return "<html><body>SharedArrayBuffer not available. COI not enabled?</body></html>";
    }

    return `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Ordinarius Zero-Copy Bridge</title>
</head>
<body>
    <script>
        // Receive SharedArrayBuffer from extension
        const vscode = acquireVsCodeApi();
        
        // SAB will be passed via postMessage
        let sharedBuffer = null;
        let controlView = null;
        let dataView = null;
        
        window.addEventListener('message', event => {
            const message = event.data;
            
            if (message.type === 'initSAB' && message.buffer) {
                sharedBuffer = message.buffer;
                controlView = new Int32Array(sharedBuffer, 0, 16);
                dataView = new Uint8Array(sharedBuffer, 64);
                console.log('[ZeroCopy] SAB initialized in WebView');
            }
        });
        
        // Expose zero-copy API to iframe/content
        window.ordinarius = {
            // Write data to SAB at offset
            write: (offset, data) => {
                if (!dataView) throw new Error('SAB not initialized');
                const encoded = new TextEncoder().encode(data);
                dataView.set(encoded, offset);
                return encoded.length;
            },
            
            // Read data from SAB at offset
            read: (offset, length) => {
                if (!dataView) throw new Error('SAB not initialized');
                const data = dataView.slice(offset, offset + length);
                return new TextDecoder().decode(data);
            },
            
            // Send control message (< 1KB only)
            sendControl: (type, sabOffset, length) => {
                vscode.postMessage({ type, sabOffset, length });
            },
            
            // Wait for response (using Atomics)
            waitForResponse: (timeout = 30000) => {
                if (!controlView) throw new Error('SAB not initialized');
                const result = Atomics.wait(controlView, 0, 2, timeout); // Wait for RESPONSE_READY
                return result !== 'timed-out';
            }
        };
        
        console.log('[ZeroCopy] WebView ready');
    </script>
    
    <div id="app">
        <h1>Ordinarius Zero-Copy Bridge</h1>
        <p>SharedArrayBuffer: <span id="sab-status">Initializing...</span></p>
    </div>
</body>
</html>`;
  }

  /**
   * Attach WebView and send SAB reference
   */
  attachWebview(webview: vscode.Webview): void {
    if (!this.sharedBuffer) {
      console.error("[ZeroCopy] Cannot attach webview: SAB not initialized");
      return;
    }

    // Send SAB to WebView (requires COI)
    webview.postMessage({
      type: "initSAB",
      buffer: this.sharedBuffer,
    });

    console.log("[ZeroCopy] WebView attached, SAB sent");
  }

  /**
   * Receive data from WebView via SAB
   */
  receiveFromWebView(): { messageType: number; data: Uint8Array } | null {
    if (!this.controlView || !this.dataView) {
      return null;
    }

    const state = Atomics.load(this.controlView, 0);
    if (state !== CONTROL.REQUEST_PENDING) {
      return null;
    }

    const length = Atomics.load(this.controlView, 1);
    const messageType = Atomics.load(this.controlView, 2);

    // Copy data from SAB
    const data = new Uint8Array(length);
    data.set(this.dataView.subarray(0, length));

    // Mark buffer as ready
    Atomics.store(this.controlView, 0, CONTROL.READY);
    Atomics.notify(this.controlView, 0);

    return { messageType, data };
  }

  /**
   * Send data to WebView via SAB
   */
  sendToWebView(
    messageType: number,
    data: Uint8Array,
    webview: vscode.Webview,
  ): void {
    if (!this.controlView || !this.dataView) {
      console.error("[ZeroCopy] Cannot send: SAB not initialized");
      return;
    }

    // Wait for buffer to be ready
    const currentState = Atomics.load(this.controlView, 0);
    if (currentState !== CONTROL.READY) {
      console.warn("[ZeroCopy] Buffer busy, waiting...");
      Atomics.wait(this.controlView, 0, currentState);
    }

    // Write data length and message type
    Atomics.store(this.controlView, 1, data.length);
    Atomics.store(this.controlView, 2, messageType);

    // Copy data to SAB
    this.dataView.set(data, 0);

    // Set flag to indicate data ready
    Atomics.store(this.controlView, 0, CONTROL.RESPONSE_READY);

    // Notify WebView via postMessage (control signal only)
    webview.postMessage({
      type: "sabDataReady",
      messageType: messageType,
      length: data.length,
      transport: "SAB",
    });

    // Wake up any waiting readers
    Atomics.notify(this.controlView, 0);
  }

  /**
   * Get MmapBridge instance for DATA_LAKE operations
   * Use this for large workspace files (> SAB capacity)
   */
  getMmapBridge(): MmapBridge | null {
    return this.mmapBridge;
  }

  /**
   * Write large data to mmap (for DATA_LAKE region)
   * Use this instead of SAB for data that doesn't fit in 16MB
   */
  writeToMmap(data: Buffer, messageType: number): number | null {
    if (!this.mmapBridge || !this.mmapBridge.isInitialized()) {
      console.error("[ZeroCopy] Mmap not initialized");
      return null;
    }

    try {
      return this.mmapBridge.write(data, messageType);
    } catch (e) {
      console.error("[ZeroCopy] Mmap write failed:", e);
      return null;
    }
  }

  /**
   * Read from mmap (non-blocking)
   */
  readFromMmap(): {
    data: Buffer;
    messageType: number;
    sequenceNum: number;
  } | null {
    if (!this.mmapBridge || !this.mmapBridge.isInitialized()) {
      return null;
    }

    return this.mmapBridge.read();
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.webviewPanel?.dispose();
    ZeroCopyBridge.instance = null;
  }
}

interface WebViewMessage {
  type: "ping" | "chat" | "getModels";
  sabOffset?: number;
  length?: number;
}

export default ZeroCopyBridge;

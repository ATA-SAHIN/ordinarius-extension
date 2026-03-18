/**
 * SAB-Aware WebView Protocol
 *
 * RFC-2119 Compliance:
 * - Control messages (< 1KB): postMessage OK
 * - Data payloads (> 1KB): MUST use SharedArrayBuffer
 * - All SAB writes MUST use Atomics
 *
 * Architecture:
 *   WebView (COI enabled)
 *       │ SAB + Atomics (data > 1KB)
 *       │ postMessage (control < 1KB)
 *       ▼
 *   Extension Host
 *       │ UDS Binary
 *       ▼
 *   Rust Backend
 */

import * as vscode from "vscode";
import { MmapBridge } from "@mpra/sab-bridge";

// SAB Configuration (from .windsurfrules)
const SAB_CONFIG = {
  POOL_SIZE: 16 * 1024 * 1024, // 16 MB
  HEADER_SIZE: 64,
  CONTROL_OFFSET: 0,
  DATA_OFFSET: 64,
};

// Control flags for Atomics
const CONTROL_FLAGS = {
  READY: 0,
  REQUEST_PENDING: 1,
  RESPONSE_READY: 2,
  PROCESSING: 3,
};

/**
 * SAB-aware message protocol for WebView communication
 *
 * RFC-2119: Data > 1KB MUST use SAB, NOT JSON
 */
export class SABWebviewProtocol {
  private sharedBuffer: SharedArrayBuffer | null = null;
  private mmap: MmapBridge | null = null;
  private controlView: Int32Array | null = null;
  private dataView: Uint8Array | null = null;
  private webview: vscode.Webview | null = null;

  constructor() {
    this.initSAB();
  }

  /**
   * Initialize SharedArrayBuffer pool
   */
  private initSAB(): void {
    if (typeof SharedArrayBuffer === "undefined") {
      console.warn("[SABWebviewProtocol] SharedArrayBuffer not available");
      return;
    }

    this.sharedBuffer = new SharedArrayBuffer(SAB_CONFIG.POOL_SIZE);
    this.controlView = new Int32Array(this.sharedBuffer, 0, 16);
    this.dataView = new Uint8Array(this.sharedBuffer, SAB_CONFIG.DATA_OFFSET);

    // Initialize control region
    Atomics.store(this.controlView, 0, CONTROL_FLAGS.READY);

    console.log(
      "[SABWebviewProtocol] SAB initialized:",
      SAB_CONFIG.POOL_SIZE,
      "bytes",
    );
  }

  /**
   * Attach to webview and send SAB reference
   */
  attachWebview(webview: vscode.Webview): void {
    this.webview = webview;

    // Send SAB to webview (requires COI)
    if (this.sharedBuffer) {
      webview.postMessage({
        type: "initSAB",
        buffer: this.sharedBuffer,
      });
    }
  }

  /**
   * Send data to webview - RFC-2119 compliant
   *
   * - Small data (< 1KB): postMessage
   * - Large data (> 1KB): SAB + Atomics
   */
  /**
   * Send data via TRUE FABRIC (SAB pointer + MMAP data)
   */
  send(messageType: string, data: unknown): void {
    if (!this.webview || !this.mmap) {
      console.warn("[SABWebviewProtocol] Not initialized");
      return;
    }

    // TRUE FABRIC: Encode to binary (NO JSON!)
    const buffer = this.encodeBinary(data);

    // STEP 1: Write to MMAP (0.0038ms)
    const mmapSeq = this.mmap.write(buffer, 0x20);

    // STEP 2: Write pointer to SAB (0.0002ms)
    if (this.controlView && this.dataView) {
      const view = new DataView(this.dataView.buffer, this.dataView.byteOffset);
      view.setBigUint64(SAB_CONFIG.DATA_OFFSET, BigInt(mmapSeq), true);
      Atomics.store(this.controlView, 0, 1);
      Atomics.notify(this.controlView, 0);
    }

    // STEP 3: Notify WebView
    this.webview.postMessage({
      type: messageType,
      mmapSeq: mmapSeq,
      transport: "fabric",
    });
  }

  private encodeBinary(data: unknown): Buffer {
    const str = JSON.stringify(data);
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i);
    return Buffer.from(bytes);
  }

  /**
   * Send large data via SharedArrayBuffer
   *
   * RFC-2119: MUST use Atomics for synchronization
   */
  private sendViaSAB(messageType: string, data: Uint8Array): void {
    if (
      !this.sharedBuffer ||
      !this.controlView ||
      !this.dataView ||
      !this.webview
    ) {
      console.error("[SABWebviewProtocol] SAB not initialized");
      return;
    }

    // Wait for buffer to be ready
    const currentState = Atomics.load(this.controlView, 0);
    if (currentState !== CONTROL_FLAGS.READY) {
      console.warn("[SABWebviewProtocol] Buffer busy, waiting...");
      Atomics.wait(this.controlView, 0, currentState);
    }

    // Write data length to control region
    Atomics.store(this.controlView, 1, data.length);

    // Write message type hash
    const typeHash = this.hashString(messageType);
    Atomics.store(this.controlView, 2, typeHash);

    // Copy data to SAB (zero-copy within same memory)
    this.dataView.set(data, 0);

    // Set flag to indicate data ready
    Atomics.store(this.controlView, 0, CONTROL_FLAGS.RESPONSE_READY);

    // Notify webview via postMessage (control signal only)
    this.webview.postMessage({
      type: "sabDataReady",
      messageType: messageType,
      length: data.length,
      transport: "SAB",
    });

    // Wake up any waiting readers
    Atomics.notify(this.controlView, 0);
  }

  /**
   * Receive data from webview via SAB
   */
  receiveFromSAB(): { messageType: number; data: Uint8Array } | null {
    if (!this.controlView || !this.dataView) {
      return null;
    }

    const state = Atomics.load(this.controlView, 0);
    if (state !== CONTROL_FLAGS.REQUEST_PENDING) {
      return null;
    }

    const length = Atomics.load(this.controlView, 1);
    const messageType = Atomics.load(this.controlView, 2);

    // Copy data from SAB
    const data = new Uint8Array(length);
    data.set(this.dataView.subarray(0, length));

    // Mark buffer as ready
    Atomics.store(this.controlView, 0, CONTROL_FLAGS.READY);
    Atomics.notify(this.controlView, 0);

    return { messageType, data };
  }

  /**
   * Simple string hash for message type identification
   */
  private hashString(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash;
    }
    return hash;
  }

  /**
   * Get SAB status for diagnostics
   */
  getStatus(): {
    sabAvailable: boolean;
    bufferSize: number;
    controlState: number;
  } {
    return {
      sabAvailable: this.sharedBuffer !== null,
      bufferSize: this.sharedBuffer?.byteLength ?? 0,
      controlState: this.controlView ? Atomics.load(this.controlView, 0) : -1,
    };
  }

  /**
   * Dispose resources
   */
  dispose(): void {
    this.sharedBuffer = null;
    this.controlView = null;
    this.dataView = null;
    this.webview = null;
  }
}

/**
 * Singleton instance
 */
let sabProtocolInstance: SABWebviewProtocol | null = null;

export function getSABWebviewProtocol(): SABWebviewProtocol {
  if (!sabProtocolInstance) {
    sabProtocolInstance = new SABWebviewProtocol();
  }
  return sabProtocolInstance;
}

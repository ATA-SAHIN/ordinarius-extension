/**
 * Fabric Module - Ordinarius Zero-Copy Integration
 *
 * RFC-2119 Compliance:
 * - MUST use Unix Domain Socket (UDS) for backend communication
 * - MUST use SharedArrayBuffer + Atomics for WebView communication
 * - HTTP/REST/WebSocket for internal IPC is PROHIBITED
 * - Data > 1KB MUST use SAB or Arrow, NOT JSON
 */

export { UdsClient, getUdsClient } from "./UdsClient";
export {
  OrdinariusIntegration,
  initializeOrdinarius,
} from "./OrdinariusIntegration";
export { ZeroCopyBridge } from "./ZeroCopyBridge";

// SAB WebView Protocol (RFC-2119 compliant)
export {
  SABWebviewProtocol,
  getSABWebviewProtocol,
} from "../SABWebviewProtocol";

// Re-export message types and Arrow utils from shared package
export {
  encodeRagResults,
  decodeRagResults,
  encodeWithArrow,
  decodeWithArrow,
  ARROW_THRESHOLD,
} from "@mpra/shared-mmap";
export { MessageType } from "@mpra/shared-mmap";
export {
  SABBridge,
  MmapBridge,
  SAB_CONFIG,
  SAB_REGIONS,
  CONTROL_FLAGS,
} from "@mpra/sab-bridge";

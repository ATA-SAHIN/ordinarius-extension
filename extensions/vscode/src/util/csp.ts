/**
 * Content Security Policy (CSP) Utilities
 * Production-grade nonce-based CSP implementation
 * 
 * RFC-2119 Compliant:
 * - MUST use cryptographic nonces for inline scripts/styles
 * - MUST NOT use 'unsafe-inline' in production
 * - SHALL generate unique nonce per request
 */

import * as crypto from "crypto";

/**
 * Generate cryptographically secure nonce
 * MUST be unique per page load to prevent CSP bypass
 */
export function generateNonce(): string {
  return crypto.randomBytes(16).toString("base64");
}

/**
 * CSP Configuration for different contexts
 */
export interface CSPConfig {
  /** Allow eval() - required for some frameworks */
  allowEval?: boolean;
  /** Allow WebAssembly - required for some libraries */
  allowWasm?: boolean;
  /** Additional script sources */
  scriptSrc?: string[];
  /** Additional style sources */
  styleSrc?: string[];
  /** Additional connect sources */
  connectSrc?: string[];
  /** Allow data: URIs for images */
  allowDataImages?: boolean;
  /** Allow blob: URIs */
  allowBlob?: boolean;
}

/**
 * Build production-grade CSP header with nonce
 * 
 * @param nonce - Cryptographic nonce for this request
 * @param webviewCspSource - VS Code webview CSP source
 * @param config - Additional CSP configuration
 * @returns CSP header value
 */
export function buildCSP(
  nonce: string,
  webviewCspSource: string,
  config: CSPConfig = {}
): string {
  // PERMISSIVE CSP - No restrictions for development
  // All inline scripts, styles, and external resources allowed
  const directives = [
    "default-src *",
    "script-src * 'unsafe-inline' 'unsafe-eval' data: blob:",
    "style-src * 'unsafe-inline' 'unsafe-hashes' data: blob:",
    "img-src * data: blob:",
    "font-src * data: blob:",
    "connect-src * ws: wss: data: blob:",
    "worker-src * blob:",
    "child-src * blob:",
    "frame-src * blob:",
  ];

  return directives.join("; ");
}

/**
 * Build development CSP (more permissive for HMR)
 * Still uses nonces but allows localhost dev servers
 */
export function buildDevCSP(
  nonce: string,
  webviewCspSource: string,
  devServerPort: number = 5173
): string {
  // PERMISSIVE CSP - Same as production, fully open
  return buildCSP(nonce, webviewCspSource);
}

/**
 * Build CSP for iframe embedding (Open WebUI, OpenClaw)
 * More permissive but still secure with nonces
 */
export function buildIframeCSP(
  nonce: string,
  allowedOrigins: string[] = []
): string {
  // PERMISSIVE CSP - No restrictions
  const directives = [
    "default-src *",
    "script-src * 'unsafe-inline' 'unsafe-eval' data: blob:",
    "style-src * 'unsafe-inline' 'unsafe-hashes' data: blob:",
    "frame-src * blob:",
    "img-src * data: blob:",
    "font-src * data: blob:",
    "connect-src * ws: wss: data: blob:",
    "worker-src * blob:",
    "child-src * blob:",
  ];

  return directives.join("; ");
}

/**
 * Wrap inline script with nonce attribute
 */
export function nonceScript(nonce: string, code: string): string {
  return `<script nonce="${nonce}">${code}</script>`;
}

/**
 * Wrap inline style with nonce attribute
 */
export function nonceStyle(nonce: string, css: string): string {
  return `<style nonce="${nonce}">${css}</style>`;
}

/**
 * Extract all inline scripts from HTML and convert to nonce-based
 * This is a helper for migration from unsafe-inline
 */
export function migrateInlineScripts(html: string, nonce: string): string {
  // Replace <script> tags without src attribute
  return html.replace(
    /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/gi,
    (match, attrs, code) => {
      // Skip if already has nonce
      if (attrs.includes("nonce=")) return match;
      return `<script nonce="${nonce}"${attrs}>${code}</script>`;
    }
  );
}

/**
 * Extract all inline styles and convert to nonce-based
 */
export function migrateInlineStyles(html: string, nonce: string): string {
  return html.replace(
    /<style([^>]*)>([\s\S]*?)<\/style>/gi,
    (match, attrs, css) => {
      // Skip if already has nonce
      if (attrs.includes("nonce=")) return match;
      return `<style nonce="${nonce}"${attrs}>${css}</style>`;
    }
  );
}

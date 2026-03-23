/**
 * UDS Client for Ordinarius Fabric
 *
 * RFC-2119 Compliance:
 * - MUST use Unix Domain Socket for IPC
 * - MUST use harmonized opcodes from @mpra/shared-memory
 * - MUST NOT use JSON for data > 1KB
 */

import * as net from "net";
import * as fs from "fs";
import {
  MessageType,
  decodeMmapRagResults,
  type RagResult,
} from "@mpra/shared-mmap";

/**
 * UDS Configuration
 * Monorepo-optimized: Direct path to core/fabric socket
 */
const UDS_CONFIG = {
  socketPath: "/home/ata/Desktop/Y/run/ordinarius.sock",
  timeout: 30000, // 30 seconds
  maxRetries: 3,
} as const;

/**
 * UDS Response
 */
export interface UdsResponse {
  messageType: MessageType;
  status: number;
  data: Uint8Array;
}

/**
 * UDS Client for communicating with Rust backend
 */
export class UdsClient {
  private static instance: UdsClient | null = null;

  private constructor() {}

  /**
   * Get singleton instance
   */
  static getInstance(): UdsClient {
    if (!UdsClient.instance) {
      UdsClient.instance = new UdsClient();
    }
    return UdsClient.instance;
  }

  /**
   * Check if UDS socket exists
   */
  isAvailable(): boolean {
    return fs.existsSync(UDS_CONFIG.socketPath);
  }

  /**
   * Send a ping to check backend health
   * RFC-2119: MUST suppress connection errors gracefully
   */
  async ping(): Promise<boolean> {
    try {
      const response = await this.send(MessageType.Ping, new Uint8Array(0));
      return response.messageType === MessageType.Pong;
    } catch (error: any) {
      // Suppress ECONNREFUSED errors (backend not running is expected)
      if (error?.code !== "ECONNREFUSED" && error?.code !== "ENOENT") {
        console.warn("[UdsClient] Ping failed:", error.message);
      }
      return false;
    }
  }

  /**
   * Send chat request to backend
   *
   * @param prompt Chat prompt
   * @returns AsyncGenerator for streaming response
   */
  async *chat(prompt: string): AsyncGenerator<string> {
    const encoder = new TextEncoder();
    const promptData = encoder.encode(prompt);

    yield* this.sendStreaming(MessageType.Chat, promptData);
  }

  /**
   * Send a message to the UDS backend
   *
   * @param messageType Message type (harmonized opcode)
   * @param payload Binary payload
   * @returns Response from backend
   */
  async send(
    messageType: MessageType,
    payload: Uint8Array,
  ): Promise<UdsResponse> {
    return new Promise((resolve, reject) => {
      if (!this.isAvailable()) {
        reject(new Error(`UDS socket not found: ${UDS_CONFIG.socketPath}`));
        return;
      }

      const client = net.createConnection({ path: UDS_CONFIG.socketPath });
      const chunks: Buffer[] = [];
      let timeoutHandle: NodeJS.Timeout;

      // Set timeout
      timeoutHandle = setTimeout(() => {
        client.destroy();
        reject(new Error("UDS request timeout"));
      }, UDS_CONFIG.timeout);

      client.on("connect", () => {
        // Binary protocol: [1 byte opcode][4 bytes length][payload]
        const header = Buffer.alloc(5);
        header.writeUInt8(messageType, 0);
        header.writeUInt32LE(payload.length, 1);

        client.write(header);
        if (payload.length > 0) {
          client.write(Buffer.from(payload));
        }
      });

      client.on("data", (chunk) => {
        chunks.push(chunk);
      });

      client.on("end", () => {
        clearTimeout(timeoutHandle);

        const data = Buffer.concat(chunks);
        if (data.length < 2) {
          reject(new Error("Invalid response: too short"));
          return;
        }

        // Parse response: [1 byte message type][1 byte status][payload]
        const responseType = data.readUInt8(0) as MessageType;
        const status = data.readUInt8(1);
        const responseData = new Uint8Array(
          data.buffer,
          data.byteOffset + 2,
          data.length - 2,
        );

        resolve({
          messageType: responseType,
          status,
          data: responseData,
        });

        client.destroy();
      });

      client.on("error", (error) => {
        clearTimeout(timeoutHandle);
        reject(error);
      });
    });
  }

  /**
   * Send a message and receive streaming response
   *
   * @param messageType Message type
   * @param payload Binary payload
   * @returns AsyncGenerator for streaming chunks
   */
  async *sendStreaming(
    messageType: MessageType,
    payload: Uint8Array,
  ): AsyncGenerator<string> {
    if (!this.isAvailable()) {
      throw new Error(`UDS socket not found: ${UDS_CONFIG.socketPath}`);
    }

    const client = net.createConnection({ path: UDS_CONFIG.socketPath });
    const decoder = new TextDecoder();

    // Send request
    await new Promise<void>((resolve, reject) => {
      client.on("connect", () => {
        // Binary protocol: [1 byte opcode][4 bytes length][payload]
        const header = Buffer.alloc(5);
        header.writeUInt8(messageType, 0);
        header.writeUInt32LE(payload.length, 1);

        client.write(header);
        if (payload.length > 0) {
          client.write(Buffer.from(payload));
        }
        resolve();
      });

      client.on("error", reject);

      setTimeout(() => {
        reject(new Error("Connection timeout"));
      }, 5000);
    });

    // Stream response
    try {
      for await (const chunk of client) {
        // Parse chunk: [1 byte message type][1 byte status][text]
        if (chunk.length < 2) continue;

        const responseType = chunk.readUInt8(0);
        const status = chunk.readUInt8(1);

        if (status !== 0) {
          throw new Error(`Backend error: status ${status}`);
        }

        // Extract text (skip first 2 bytes)
        const text = decoder.decode(
          new Uint8Array(chunk.buffer, chunk.byteOffset + 2, chunk.length - 2),
        );

        if (text.length > 0) {
          yield text;
        }

        // Check if this is the final chunk
        if (responseType === MessageType.ChatResponse) {
          break;
        }
      }
    } finally {
      client.destroy();
    }
  }

  /**
   * Get models from Ollama via backend
   *
   * RFC-2119: JSON OK here because models list is typically < 1KB
   */
  async getModels(): Promise<string[]> {
    try {
      const response = await this.send(
        MessageType.GetModels,
        new Uint8Array(0),
      );
      const decoder = new TextDecoder();
      const modelsStr = decoder.decode(response.data);

      // Models are comma-separated, not JSON (from Rust backend)
      // This is < 1KB, so string parsing is compliant
      return modelsStr
        .split(",")
        .map((m) => m.trim())
        .filter((m) => m.length > 0);
    } catch (error) {
      console.error("[UdsClient] Failed to get models:", error);
      return [];
    }
  }

  /**
   * Search RAG index
   *
   * RFC-2119 COMPLIANCE:
   * - For data < 1KB: JSON parsing is allowed
   * - For data > 1KB: MUST use Apache Arrow
   */
  async ragSearch(query: string): Promise<RagResult[]> {
    const encoder = new TextEncoder();
    const queryData = encoder.encode(query);

    try {
      const response = await this.send(MessageType.RagSearch, queryData);

      // RFC-2119: Use MMAP decoder (Arrow PROHIBITED - 237x slower)
      return decodeMmapRagResults(response.data);
    } catch (error) {
      console.error("[UdsClient] RAG search failed:", error);
      return [];
    }
  }
}

/**
 * Get singleton UDS client instance
 */
export function getUdsClient(): UdsClient {
  return UdsClient.getInstance();
}

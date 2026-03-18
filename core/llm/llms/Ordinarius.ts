/**
 * Ordinarius LLM Provider
 *
 * RFC-2119 Compliance:
 * - MUST use UDS for communication (not HTTP)
 * - MUST use harmonized opcodes from MPRA v5.0
 * - MUST support streaming responses
 */

import * as net from "net";
import { ChatMessage, CompletionOptions, LLMOptions } from "../../index.js";
import { BaseLLM } from "../index.js";

// Harmonized opcodes (source: ordinarius-core/src/fabric/mod.rs)
const MessageType = {
  Ping: 0x01,
  Pong: 0x02,
  Chat: 0x03,
  ChatResponse: 0x04,
  GetModels: 0x50,
  GetModelsResponse: 0x51,
};

// Default socket path
const DEFAULT_SOCKET_PATH =
  "/home/ata/Desktop/Y/ordinarius-v1/engines/ordinarius-core/run/ordinarius.sock";

export interface OrdinariusOptions extends LLMOptions {
  socketPath?: string;
}

class Ordinarius extends BaseLLM {
  static providerName = "ordinarius";
  static defaultOptions: Partial<OrdinariusOptions> = {
    model: "qwen2.5-coder:7b",
  };

  private socketPath: string;

  constructor(options: OrdinariusOptions) {
    super(options);
    this.socketPath = options.socketPath || DEFAULT_SOCKET_PATH;
  }

  get providerName(): string {
    return "ordinarius";
  }

  /**
   * Check if backend is available
   */
  async ping(): Promise<boolean> {
    return new Promise((resolve) => {
      const client = net.createConnection({ path: this.socketPath });

      client.on("connect", () => {
        const message = Buffer.alloc(5);
        message.writeUInt8(MessageType.Ping, 0);
        message.writeUInt32LE(0, 1);
        client.write(new Uint8Array(message));
      });

      client.on("data", (data) => {
        const responseType = data.readUInt8(0);
        client.destroy();
        resolve(responseType === MessageType.Pong);
      });

      client.on("error", () => {
        resolve(false);
      });

      setTimeout(() => {
        client.destroy();
        resolve(false);
      }, 5000);
    });
  }

  /**
   * Get available models from Ollama via UDS
   */
  async listModels(): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const client = net.createConnection({ path: this.socketPath });

      client.on("connect", () => {
        const message = Buffer.alloc(5);
        message.writeUInt8(MessageType.GetModels, 0);
        message.writeUInt32LE(0, 1);
        client.write(new Uint8Array(message));
      });

      client.on("data", (data) => {
        const responseType = data.readUInt8(0);
        if (responseType === MessageType.GetModelsResponse) {
          const modelsStr = data.slice(2).toString("utf-8");
          const models = modelsStr
            .split(",")
            .map((m) => m.trim())
            .filter((m) => m);
          client.destroy();
          resolve(models);
        } else {
          client.destroy();
          reject(new Error("Unexpected response"));
        }
      });

      client.on("error", (err) => {
        reject(err);
      });
    });
  }

  /**
   * Stream chat completion via UDS binary protocol
   */
  protected async *_streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    // Convert messages to prompt
    const prompt = messages
      .map(
        (m) =>
          `${m.role}: ${typeof m.content === "string" ? m.content : JSON.stringify(m.content)}`,
      )
      .join("\n");

    const encoder = new TextEncoder();
    const promptData = encoder.encode(prompt);

    const chunks: string[] = [];

    await new Promise<void>((resolve, reject) => {
      const client = net.createConnection({ path: this.socketPath });

      signal.addEventListener("abort", () => {
        client.destroy();
        reject(new Error("Aborted"));
      });

      client.on("connect", () => {
        // Send Chat message with harmonized opcode 0x03
        const message = Buffer.alloc(5 + promptData.length);
        message.writeUInt8(MessageType.Chat, 0);
        message.writeUInt32LE(promptData.length, 1);
        message.set(promptData, 5);
        client.write(new Uint8Array(message));
      });

      client.on("data", (chunk) => {
        if (chunk.length < 2) return;

        const messageType = chunk.readUInt8(0);
        const text = chunk.slice(2).toString("utf-8");

        chunks.push(text);

        // 0x04 = ChatResponse (final chunk)
        if (messageType === MessageType.ChatResponse) {
          client.destroy();
          resolve();
        }
      });

      client.on("error", (err) => {
        reject(err);
      });

      client.on("close", () => {
        resolve();
      });
    });

    // Yield accumulated content
    const fullContent = chunks.join("");
    yield {
      role: "assistant",
      content: fullContent,
    };
  }

  /**
   * Stream completion via UDS
   */
  protected async *_streamComplete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<string> {
    for await (const message of this._streamChat(
      [{ role: "user", content: prompt }],
      signal,
      options,
    )) {
      if (typeof message.content === "string") {
        yield message.content;
      }
    }
  }

  /**
   * Non-streaming completion
   */
  protected async _complete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): Promise<string> {
    let result = "";
    for await (const chunk of this._streamComplete(prompt, signal, options)) {
      result += chunk;
    }
    return result;
  }
}

export default Ordinarius;

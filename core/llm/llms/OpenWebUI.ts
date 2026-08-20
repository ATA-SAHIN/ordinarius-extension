import { streamResponse } from "@continuedev/fetch";
import { ChatMessage, CompletionOptions, LLMOptions } from "../../index.js";
import { renderChatMessage } from "../../util/messageContent.js";
import { BaseLLM } from "../index.js";
import WebSocket from "ws";

// OpenWebUI Workspace Model Response
interface OpenWebUIModel {
  id: string;
  user_id: string;
  base_model_id: string | null;
  name: string;
  params: Record<string, any>;
  meta: {
    profile_image_url?: string;
    description?: string | null;
    capabilities?: Record<string, boolean>;
    suggestion_prompts?: any;
    tags?: string[];
  };
  is_active: boolean;
  updated_at: number;
  created_at: number;
}

interface OpenWebUIModelsListResponse {
  items: OpenWebUIModel[];
  total: number;
}

// OpenAI-compatible chat message format
interface OpenAIChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  tool_calls?: any[];
  tool_call_id?: string;
}

// OpenAI-compatible chat completion request
interface OpenAIChatCompletionRequest {
  model: string;
  messages: OpenAIChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  stop?: string | string[];
  presence_penalty?: number;
  frequency_penalty?: number;
  tools?: any[];
  ordinarius?: unknown;
}

// OpenAI-compatible streaming response chunk
interface OpenAIChatCompletionChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: string;
      content?: string;
      tool_calls?: any[];
    };
    finish_reason: string | null;
  }>;
}

// Model cache with TTL
interface ModelCache {
  data: string[];
  timestamp: number;
  ttl: number;
}

class OpenWebUI extends BaseLLM {
  static providerName = "open-webui";
  static defaultOptions: Partial<LLMOptions> = {
    apiBase: "http://localhost:3000/api",
    model: "AUTODETECT",
  };

  // Performance: In-memory cache with 5-minute TTL
  private modelCache: ModelCache = {
    data: [],
    timestamp: 0,
    ttl: 5 * 60 * 1000, // 5 minutes
  };

  // WebSocket for real-time model sync
  private ws: WebSocket | null = null;
  private wsReconnectTimer: NodeJS.Timeout | null = null;

  constructor(options: LLMOptions) {
    super(options);
    this.setupWebSocket();
  }

  /**
   * Setup WebSocket connection for real-time model sync
   * Optional feature - gracefully degrades if server is not available
   */
  private setupWebSocket(): void {
    // WebSocket is optional - only connect if server is available
    // This prevents error spam when WebSocket server (port 3002) is not running
    try {
      this.ws = new WebSocket("ws://127.0.0.1:3002");

      this.ws.on("open", () => {
        console.log("[OpenWebUI] WebSocket connected for real-time sync");
      });

      this.ws.on("message", (data: Buffer) => {
        try {
          const { type } = JSON.parse(data.toString());
          if (type === "MODEL_CHANGED") {
            console.log(
              "[OpenWebUI] Model change detected, invalidating cache",
            );
            // Invalidate cache to force refresh on next listModels call
            this.modelCache.timestamp = 0;
          }
        } catch (error) {
          // Silently ignore message parsing errors
        }
      });

      this.ws.on("close", () => {
        // Don't spam logs or retry - WebSocket is optional
        this.ws = null;
      });

      this.ws.on("error", (error: Error) => {
        // Silently ignore connection errors - WebSocket server is optional
        // The extension works fine without it (just no real-time model sync)
        this.ws = null;
      });
    } catch (error) {
      // Silently ignore setup errors - WebSocket is optional
      this.ws = null;
    }
  }

  /**
   * Cleanup WebSocket connection
   */
  dispose(): void {
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private getEndpoint(path: string): URL {
    let base = this.apiBase;

    // Binary compatibility: replace localhost with 127.0.0.1
    if (process.env.IS_BINARY) {
      base = base?.replace("localhost", "127.0.0.1");
    }

    return new URL(path, base);
  }

  private _convertToChatMessage(message: ChatMessage): OpenAIChatMessage {
    const baseMessage: OpenAIChatMessage = {
      role: message.role as "system" | "user" | "assistant" | "tool",
      content: renderChatMessage(message),
    };

    // Add optional fields based on message type
    if (
      message.role === "assistant" &&
      "toolCalls" in message &&
      message.toolCalls
    ) {
      baseMessage.tool_calls = message.toolCalls;
    }

    if (message.role === "tool" && "toolCallId" in message) {
      baseMessage.tool_call_id = message.toolCallId;
    }

    return baseMessage;
  }

  private _getChatCompletionRequest(
    messages: ChatMessage[],
    options: CompletionOptions,
  ): OpenAIChatCompletionRequest {
    const request: OpenAIChatCompletionRequest = {
      model: this.model,
      messages: messages.map((m) => this._convertToChatMessage(m)),
      temperature: options.temperature,
      top_p: options.topP,
      max_tokens: options.maxTokens,
      stream: options.stream ?? true,
      stop: options.stop,
      presence_penalty: options.presencePenalty,
      frequency_penalty: options.frequencyPenalty,
      ...(options.tools && { tools: options.tools }),
    };

    if ("ordinariusEnvelope" in options && options.ordinariusEnvelope) {
      request.ordinarius = options.ordinariusEnvelope;
    }

    return request;
  }

  protected async *_streamChat(
    messages: ChatMessage[],
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<ChatMessage> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    // API key authentication
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const requestBody = this._getChatCompletionRequest(messages, options);

    // Performance: Retry with exponential backoff
    const response = await this.fetchWithRetry(
      this.getEndpoint("v1/chat/completions"),
      {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody),
        signal,
      },
      3, // max retries
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Open WebUI API error (${response.status}): ${errorText}`,
      );
    }

    // Streaming response
    if (requestBody.stream) {
      let buffer = "";
      for await (const value of streamResponse(response)) {
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed === "data: [DONE]") {
            continue;
          }

          if (trimmed.startsWith("data: ")) {
            try {
              const jsonStr = trimmed.slice(6); // Remove "data: " prefix
              const chunk = JSON.parse(jsonStr) as OpenAIChatCompletionChunk;

              const delta = chunk.choices[0]?.delta;
              if (delta?.content) {
                yield {
                  role: "assistant",
                  content: delta.content,
                };
              }

              if (delta?.tool_calls) {
                yield {
                  role: "assistant",
                  content: "",
                  toolCalls: delta.tool_calls,
                };
              }
            } catch (e) {
              // Skip malformed chunks
              console.warn(`Failed to parse SSE chunk: ${trimmed}`, e);
            }
          }
        }
      }
    } else {
      // Non-streaming response
      const data = await response.json();
      const content = data.choices[0]?.message?.content || "";
      yield {
        role: "assistant",
        content,
      };
    }
  }

  protected async *_streamComplete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<string> {
    // Convert to chat format (Open WebUI uses chat completions endpoint)
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: prompt,
      },
    ];

    for await (const chunk of this._streamChat(messages, signal, options)) {
      yield renderChatMessage(chunk);
    }
  }

  async listModels(): Promise<string[]> {
    // Performance: Check cache first
    const now = Date.now();
    if (
      this.modelCache.data.length > 0 &&
      now - this.modelCache.timestamp < this.modelCache.ttl
    ) {
      return this.modelCache.data;
    }

    try {
      // Use AuthTokenServer bridge for secure token handling
      const response = await fetch("http://127.0.0.1:3001/models/list");

      if (!response.ok) {
        throw new Error(
          `Failed to list Open WebUI models (${response.status}): ${await response.text()}`,
        );
      }

      const data = (await response.json()) as OpenWebUIModelsListResponse;

      // Extract model IDs
      const models = data.items.filter((m) => m.is_active).map((m) => m.id);

      // Update cache
      this.modelCache = {
        data: models,
        timestamp: now,
        ttl: this.modelCache.ttl,
      };

      return models;
    } catch (error) {
      throw new Error(
        `Failed to list Open WebUI models. Make sure Open WebUI is running at ${this.apiBase}. Error: ${error}`,
      );
    }
  }

  /**
   * Performance: Fetch with exponential backoff retry
   */
  private async fetchWithRetry(
    url: URL,
    options: RequestInit,
    maxRetries: number = 3,
  ): Promise<Response> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        return await this.fetch(url, options);
      } catch (error) {
        lastError = error as Error;

        // Don't retry on abort
        if (options.signal?.aborted) {
          throw error;
        }

        // Exponential backoff: 1s, 2s, 4s
        if (attempt < maxRetries - 1) {
          const delay = Math.pow(2, attempt) * 1000;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    throw lastError || new Error("Fetch failed after retries");
  }

  /**
   * Performance: Clear model cache (useful for testing or manual refresh)
   */
  public clearModelCache(): void {
    this.modelCache = {
      data: [],
      timestamp: 0,
      ttl: this.modelCache.ttl,
    };
  }
}

export default OpenWebUI;

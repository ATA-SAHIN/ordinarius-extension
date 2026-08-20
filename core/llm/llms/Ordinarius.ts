/**
 * Ordinarius LLM Provider
 *
 * OpenAI-compatible HTTP API provider with full tool calling support.
 * Uses the same format as Open WebUI for seamless agent mode integration.
 */

import { streamResponse } from "@continuedev/fetch";
import type { OrdinariusStreamEnvelope } from "../../ordinarius/expertSession";
import { ChatMessage, CompletionOptions, LLMOptions, Tool } from "../../index.js";
import { renderChatMessage } from "../../util/messageContent.js";
import { BaseLLM } from "../index.js";

// OpenAI-compatible chat message format
interface OpenAIChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

// OpenAI-compatible tool call format
interface OpenAIToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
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
  tools?: Tool[];
  tool_choice?: "auto" | "none" | { type: "function"; function: { name: string } };
  /** Extension field — Open WebUI / Ordinarius Lab validates server-side */
  ordinarius?: OrdinariusStreamEnvelope;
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
      tool_calls?: Array<{
        index: number;
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason: string | null;
  }>;
}

export interface OrdinariusOptions extends LLMOptions {
  apiBase?: string;
  apiKey?: string;
}

class Ordinarius extends BaseLLM {
  static providerName = "ordinarius";
  static defaultOptions: Partial<OrdinariusOptions> = {
    apiBase: "http://localhost:18789",
    model: "qwen3.5:9b",
  };

  constructor(options: OrdinariusOptions) {
    super(options);
  }

  get providerName(): string {
    return "ordinarius";
  }

  private getEndpoint(path: string): URL {
    let base = this.apiBase || "http://localhost:18789";

    // Binary compatibility: replace localhost with 127.0.0.1
    if (process.env.IS_BINARY) {
      base = base.replace("localhost", "127.0.0.1");
    }

    // Ensure base ends with /
    if (!base.endsWith("/")) {
      base += "/";
    }

    return new URL(path, base);
  }

  private _convertToChatMessage(message: ChatMessage): OpenAIChatMessage {
    const baseMessage: OpenAIChatMessage = {
      role: message.role as "system" | "user" | "assistant" | "tool",
      content: renderChatMessage(message),
    };

    // Add tool_calls for assistant messages
    if (
      message.role === "assistant" &&
      "toolCalls" in message &&
      message.toolCalls
    ) {
      baseMessage.tool_calls = message.toolCalls as OpenAIToolCall[];
    }

    // Add tool_call_id for tool response messages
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
    };

    // Add tools if provided
    if (options.tools && options.tools.length > 0) {
      request.tools = options.tools;
      request.tool_choice = "auto";
    }

    if ("ordinariusEnvelope" in options && options.ordinariusEnvelope) {
      request.ordinarius = options.ordinariusEnvelope;
    }

    return request;
  }

  /**
   * Stream chat completion via OpenAI-compatible HTTP API with tool calling support
   */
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

    const response = await this.fetch(
      this.getEndpoint("v1/chat/completions"),
      {
        method: "POST",
        headers,
        body: JSON.stringify(requestBody),
        signal,
      },
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Ordinarius API error (${response.status}): ${errorText}`,
      );
    }

    // Streaming response
    if (requestBody.stream) {
      let buffer = "";
      // Track tool calls across chunks (they come incrementally)
      const toolCallsInProgress: Map<number, {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }> = new Map();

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

              // Handle content delta
              if (delta?.content) {
                yield {
                  role: "assistant",
                  content: delta.content,
                };
              }

              // Handle tool calls delta (incremental)
              if (delta?.tool_calls) {
                for (const toolCallDelta of delta.tool_calls) {
                  const index = toolCallDelta.index;

                  if (!toolCallsInProgress.has(index)) {
                    toolCallsInProgress.set(index, {
                      id: toolCallDelta.id || "",
                      type: "function",
                      function: {
                        name: toolCallDelta.function?.name || "",
                        arguments: toolCallDelta.function?.arguments || "",
                      },
                    });
                  } else {
                    const existing = toolCallsInProgress.get(index)!;
                    if (toolCallDelta.id) existing.id = toolCallDelta.id;
                    // type is always "function"
                    if (toolCallDelta.function?.name) {
                      existing.function.name = toolCallDelta.function.name;
                    }
                    if (toolCallDelta.function?.arguments) {
                      existing.function.arguments += toolCallDelta.function.arguments;
                    }
                  }
                }

                // Yield accumulated tool calls
                const toolCalls = Array.from(toolCallsInProgress.values());
                yield {
                  role: "assistant",
                  content: "",
                  toolCalls: toolCalls,
                };
              }
            } catch (e) {
              // Skip malformed chunks
              console.warn(`[Ordinarius] Failed to parse SSE chunk: ${trimmed}`, e);
            }
          }
        }
      }
    } else {
      // Non-streaming response
      const data = await response.json();
      const choice = data.choices[0];

      if (choice?.message?.tool_calls) {
        yield {
          role: "assistant",
          content: choice.message.content || "",
          toolCalls: choice.message.tool_calls,
        };
      } else {
        yield {
          role: "assistant",
          content: choice?.message?.content || "",
        };
      }
    }
  }

  /**
   * Stream completion
   */
  protected async *_streamComplete(
    prompt: string,
    signal: AbortSignal,
    options: CompletionOptions,
  ): AsyncGenerator<string> {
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

  /**
   * List available models from Ordinarius backend
   */
  async listModels(): Promise<string[]> {
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const response = await this.fetch(
        this.getEndpoint("v1/models"),
        {
          method: "GET",
          headers,
        },
      );

      if (!response.ok) {
        throw new Error(`Failed to list models: ${response.status}`);
      }

      const data = await response.json();

      // OpenAI format: { data: [{ id: "model-name", ... }] }
      if (data.data && Array.isArray(data.data)) {
        return data.data.map((m: { id: string }) => m.id);
      }

      // Alternative format: string array
      if (Array.isArray(data)) {
        return data;
      }

      return [];
    } catch (error) {
      console.error("[Ordinarius] Failed to list models:", error);
      return [];
    }
  }
}

export default Ordinarius;

import {
  ActionReducerMapBuilder,
  AsyncThunk,
  PayloadAction,
  createSelector,
  createSlice,
} from "@reduxjs/toolkit";
import { JSONContent } from "@tiptap/react";
import {
  ApplyState,
  AssistantChatMessage,
  BaseSessionMetadata,
  ChatHistoryItem,
  ChatMessage,
  ContextItem,
  ContextItemWithId,
  FileSymbolMap,
  McpUiState,
  MessageModes,
  PromptLog,
  RuleMetadata,
  Session,
  ThinkingChatMessage,
  Tool,
  ToolCallDelta,
  ToolCallState,
} from "core";
import type { RemoteSessionMetadata } from "core/control-plane/client";
import { mergeReasoningDetails } from "core/llm/openaiTypeConverters";
import { NEW_SESSION_TITLE } from "core/util/constants";
import {
  renderChatMessage,
  renderContextItems,
} from "core/util/messageContent";
import { findUriInDirs, getUriPathBasename } from "core/util/uri";
import type {
  OrdinariusExecutionMode,
  OrdinariusExpertId,
} from "core/ordinarius/expertSession";
import {
  DEFAULT_ORDINARIUS_EXECUTION_MODE,
  DEFAULT_ORDINARIUS_EXPERT,
  DEFAULT_ORDINARIUS_MULTI_SEQUENCE,
} from "core/ordinarius/expertSession";
import { findLastIndex } from "lodash";
import { v4 as uuidv4 } from "uuid";
import { type InlineErrorMessageType } from "../../components/mainInput/InlineErrorMessage";
import {
  lastContentMark,
  snapshotNarrationBefore,
} from "../../pages/gui/ToolCallDiv/narrationTimeline";
import { toolCallCtxItemToCtxItemWithId } from "../../pages/gui/ToolCallDiv/utils";
import { classifyToolKind } from "../../util/toolKind";
import { addToolCallDeltaToState, isEditTool } from "../../util/toolCallState";
import { RootState } from "../store";
import { streamResponseThunk } from "../thunks/streamResponse";
import { findChatHistoryItemByToolCallId, findToolCallById } from "../util";

/**
 * Helper function to filter out duplicate edit/search-replace tool calls.
 * Only keeps the first occurrence of edit tools.
 *
 * We don't support multiple parallel apply calls - see tool definitions for
 * instructions we provide to models to prevent this behavior.
 */
function filterMultipleEditToolCalls(
  toolCalls: ToolCallDelta[],
): ToolCallDelta[] {
  let hasSeenEditTool = false;

  return toolCalls.filter((toolCall) => {
    if (toolCall.function?.name && isEditTool(toolCall.function?.name)) {
      if (hasSeenEditTool) {
        return false; // Skip this duplicate edit tool
      }
      hasSeenEditTool = true;
    }

    return true;
  });
}

/**
 * Initializes tool call states for a new message containing tool calls.
 * This function is called when we receive a complete message with tool calls,
 * typically in non-streaming scenarios or when processing the first chunk
 * of a streaming message that contains tool calls.
 *
 * @param message - The chat message containing tool calls to process
 * @param lastItem - The chat history item to attach tool call states to
 */
export function handleToolCallsInMessage(
  message: ChatMessage,
  lastItem: ChatHistoryItemWithMessageId,
): void {
  if (
    (message.role === "assistant" || message.role === "thinking") &&
    message.toolCalls?.length
  ) {
    // Filter out duplicate edit/search-replace tool calls - only keep the first one
    const filteredToolCalls = filterMultipleEditToolCalls(message.toolCalls);

    // Initialize tool call states for each filtered tool call in the message
    // Each tool call gets its own state to track generation/execution progress
    lastItem.toolCallStates = filteredToolCalls.map((toolCallDelta) =>
      addToolCallDeltaToState(toolCallDelta, undefined),
    );

    // Update the message's toolCalls array to reflect the processed tool calls
    // We can safely cast because we verified the role above
    const curMessage = lastItem.message as
      | AssistantChatMessage
      | ThinkingChatMessage;
    curMessage.toolCalls = lastItem.toolCallStates.map(
      (state) => state.toolCall,
    );
  }
}

/**
 * Applies a single tool call delta to the tool call states array.
 *
 * This function handles the core logic for OpenAI-style tool call streaming where:
 * - Initial tool calls come with full details (ID, name, arguments)
 * - Subsequent argument fragments come without IDs and need to update the most recent tool call
 * - Multiple parallel tool calls can be streamed simultaneously
 *
 * @param toolCallDelta - The incoming tool call delta from the LLM stream
 * @param toolCallStates - Array of existing tool call states (modified in place)
 */
function applyToolCallDelta(
  toolCallDelta: ToolCallDelta,
  toolCallStates: ToolCallState[],
): void {
  // Find existing state by matching toolCallId - this ensures we update
  // the correct tool call even when multiple tool calls are being streamed
  let existingStateIndex = -1;

  if (toolCallDelta.id) {
    // Tool call has an ID - find by exact match
    // This handles: new tool calls or explicit updates to existing ones
    existingStateIndex = toolCallStates.findIndex(
      (state) => state.toolCallId === toolCallDelta.id,
    );
  } else {
    // No ID in delta (common in OpenAI streaming fragments)
    // Strategy: Update the most recently added tool call that's still being generated
    // This handles the pattern: initial tool call with ID, then fragments without ID
    existingStateIndex = toolCallStates.length - 1;

    // Ensure we have at least one tool call to update
    if (existingStateIndex < 0) {
      existingStateIndex = -1; // Will create new tool call
    }
  }

  const existingState =
    existingStateIndex >= 0 ? toolCallStates[existingStateIndex] : undefined;

  // Apply the delta to create an updated state (either updating existing or creating new)
  const updatedState = addToolCallDeltaToState(toolCallDelta, existingState);

  if (existingStateIndex >= 0) {
    // Update existing tool call state in place
    toolCallStates[existingStateIndex] = updatedState;
  } else {
    // Add new tool call state for a newly discovered tool call
    toolCallStates.push(updatedState);
  }
}

/**
 * Handles incremental updates to tool calls during streaming responses.
 * This function processes streaming deltas for tool calls, updating existing
 * tool call states or creating new ones as needed. It uses ID-based matching
 * to ensure tool call updates are applied to the correct tool call state.
 *
 * @param message - The streaming message chunk containing tool call deltas
 * @param lastItem - The chat history item containing existing tool call states
 */
export function handleStreamingToolCallUpdates(
  message: ChatMessage,
  lastItem: ChatHistoryItemWithMessageId,
): void {
  if (
    message.role === "assistant" &&
    message.toolCalls?.length &&
    lastItem.message.role === "assistant"
  ) {
    // Start with existing tool call states or empty array if none exist
    const existingToolCallStates = lastItem.toolCallStates || [];
    const updatedToolCallStates: ToolCallState[] = [...existingToolCallStates];

    // Filter out duplicate edit/search-replace tool calls - only keep the first one
    const filteredToolCalls = filterMultipleEditToolCalls(message.toolCalls);

    // Process each filtered tool call delta, matching by ID to update the correct state
    filteredToolCalls.forEach((toolCallDelta) => {
      applyToolCallDelta(toolCallDelta, updatedToolCallStates);
    });

    // Replace the entire tool call states array with the updated version
    lastItem.toolCallStates = updatedToolCallStates;

    // Update the message's toolCalls array to reflect current tool call states
    (lastItem.message as any).toolCalls = updatedToolCallStates.map(
      (state) => state.toolCall,
    );
  }
}

// We need this to handle reorderings (e.g. a mid-array deletion) of the messages array.
// The proper fix is adding a UUID to all chat messages, but this is the temp workaround.
export type ChatHistoryItemWithMessageId = ChatHistoryItem & {
  message: ChatMessage & { id: string };
};

const ORDINARIUS_TRACE_MAX_ENTRIES = 48;

export type OrdinariusRunTracePhase = "idle" | "running" | "complete" | "error";

export interface OrdinariusPlanStep {
  step: number;
  label: string;
  status: "pending" | "active" | "done" | "skipped";
}

export interface OrdinariusToolLifecycle {
  toolId: string;
  name: string;
  toolName?: string;
  phase: "start" | "output" | "end" | "error";
  startedAt: number;
  args?: string | Record<string, unknown>;
  result?: string;
}

export type OrdinariusExploreStats = {
  filesRead: number;
  searches: number;
  filesEdited: number;
  /** Unique file paths already counted as read */
  readPaths: string[];
  editPaths: string[];
};

export interface ModeSwitchEntry {
  fromMode: string;
  toMode: string;
  explanation?: string;
  at: number;
}

export type OrdinariusRunTraceState = {
  phase: OrdinariusRunTracePhase;
  correlationId: string | null;
  headline: string;
  entries: { at: number; text: string; type?: string }[];
  planSteps: OrdinariusPlanStep[];
  activeTools: Record<string, OrdinariusToolLifecycle>;
  approvalWaiting: { reason: string } | null;
  startedAt: number | null;
  endedAt: number | null;
  exploreStats: OrdinariusExploreStats;
  modeSwitches: ModeSwitchEntry[];
};

const INITIAL_EXPLORE_STATS: OrdinariusExploreStats = {
  filesRead: 0,
  searches: 0,
  filesEdited: 0,
  readPaths: [],
  editPaths: [],
};

const INITIAL_ORDINARIUS_RUN_TRACE: OrdinariusRunTraceState = {
  phase: "idle",
  correlationId: null,
  headline: "",
  entries: [],
  planSteps: [],
  activeTools: {},
  approvalWaiting: null,
  startedAt: null,
  endedAt: null,
  exploreStats: { ...INITIAL_EXPLORE_STATS },
  modeSwitches: [],
};

function parseToolArgs(
  args?: string | Record<string, unknown>,
): Record<string, unknown> {
  if (typeof args === "string") {
    try {
      return JSON.parse(args) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (args && typeof args === "object") {
    return args;
  }
  return {};
}

/** Advance seed To-dos (Plan / Apply / Verify) from tool lifecycle. */
function advanceSeedTodos(
  steps: OrdinariusPlanStep[],
  phase: "start" | "end",
  tool?: {
    toolName?: string;
    name?: string;
    args?: string | Record<string, unknown>;
  },
): void {
  if (!steps.length) {
    return;
  }
  const plan = steps.find((s) => /plan the work/i.test(s.label));
  const apply = steps.find((s) => /apply changes/i.test(s.label));
  const verify = steps.find((s) => /verify results/i.test(s.label));
  if (phase === "start") {
    if (plan && plan.status === "active") {
      plan.status = "done";
    }
    if (apply && apply.status === "pending") {
      apply.status = "active";
    }
    return;
  }
  // phase === "end"
  const kind = tool ? classifyToolKind(tool) : "other";
  if (kind === "write" || kind === "other" || kind === "search") {
    if (plan && plan.status !== "done") {
      plan.status = "done";
    }
    if (apply && apply.status !== "done") {
      apply.status = "done";
    }
    if (verify && verify.status === "pending") {
      verify.status = "active";
    }
  }
  if (kind === "read") {
    if (plan && plan.status !== "done") {
      plan.status = "done";
    }
    if (apply && apply.status === "active") {
      apply.status = "done";
    }
    if (verify) {
      verify.status = "done";
    } else if (apply && apply.status !== "done") {
      apply.status = "done";
    }
  }
}

function completeSeedTodos(steps: OrdinariusPlanStep[]): void {
  for (const s of steps) {
    if (s.status !== "done") {
      s.status = "done";
    }
  }
}

function bumpExploreStats(
  stats: OrdinariusExploreStats,
  tool: {
    toolName?: string;
    name?: string;
    args?: string | Record<string, unknown>;
  },
): OrdinariusExploreStats {
  const id = String(tool.toolName || tool.name || "").toLowerCase();
  const args = parseToolArgs(tool.args);
  const path = String(args.filepath || args.path || args.fileUri || "");
  const next = {
    ...stats,
    readPaths: [...stats.readPaths],
    editPaths: [...stats.editPaths],
  };
  const kind = classifyToolKind(tool);
  const looksRead = kind === "read";
  const looksWrite = kind === "write";

  if (kind === "search") {
    next.searches += 1;
  } else if (looksRead) {
    if (path && !next.readPaths.includes(path)) {
      next.readPaths.push(path);
      next.filesRead = next.readPaths.length;
    } else if (!path) {
      next.filesRead += 1;
    }
  } else if (looksWrite) {
    if (path && !next.editPaths.includes(path)) {
      next.editPaths.push(path);
      next.filesEdited = next.editPaths.length;
    } else if (!path) {
      next.filesEdited += 1;
    }
  } else if (/ide_file_editor|file_editor/.test(id) && path) {
    // Unknown action but path present — count as read so "Explored" still shows.
    if (!next.readPaths.includes(path)) {
      next.readPaths.push(path);
      next.filesRead = next.readPaths.length;
    }
  }
  return next;
}

type SessionState = {
  lastSessionId?: string;
  isSessionMetadataLoading: boolean;
  allSessionMetadata: (BaseSessionMetadata | RemoteSessionMetadata)[];
  history: ChatHistoryItemWithMessageId[];
  isStreaming: boolean;
  title: string;
  id: string;
  streamAborter: AbortController;
  mainEditorContentTrigger?: JSONContent | undefined;
  symbols: FileSymbolMap;
  mode: MessageModes;
  isInEdit: boolean;
  codeBlockApplyStates: {
    states: ApplyState[];
    curIndex: number;
  };
  newestToolbarPreviewForInput: Record<string, string>;
  hasReasoningEnabled?: boolean;
  isPruned?: boolean;
  contextPercentage?: number;
  inlineErrorMessage?: InlineErrorMessageType;
  compactionLoading: Record<number, boolean>; // Track compaction loading by message index
  /** Ordinarius toolbar: SINGLE / MULTI / AUTO (TaskCoordinator modes) */
  ordinariusExecutionMode: OrdinariusExecutionMode;
  ordinariusExpert: OrdinariusExpertId;
  /** Set when execution mode is MULTI; ignored for SINGLE/AUTO */
  ordinariusMultiSequence: OrdinariusExpertId[] | null;
  /** Native expert run: structured trace (chat bubble stays clean) */
  ordinariusRunTrace: OrdinariusRunTraceState;
  /** Plan Mode: Active plan file path (like Windsurf ~/.windsurf/plans/) */
  activePlanFile: string | null;
  /** Plan Mode: Plan content for display */
  planContent: string | null;
  /** Plan Mode: Whether plan is ready to implement */
  planReadyToImplement: boolean;
  /** Queued Messages: Messages waiting to be sent while agent is streaming */
  messageQueue: Array<{ content: string; timestamp: number }>;
  /** Auto-Continue: Track tool call count for automatic continuation */
  currentToolCallCount: number;
  /** Auto-Continue: Whether auto-continue is enabled (like Windsurf 20+ tool calls) */
  autoContinueEnabled: boolean;
  /** Named Checkpoints: User-created restore points (Windsurf Cascade parity) */
  checkpoints: Array<{
    id: string;
    name: string;
    historyIndex: number;
    timestamp: number;
  }>;
  /** Cascade Hooks: Event triggers for automation (Windsurf parity) */
  hooks: Array<{
    id: string;
    name: string;
    event: "onFileChange" | "onTerminalOutput" | "onError" | "onSessionStart" | "onSessionEnd";
    action: "notify" | "runCommand" | "sendMessage" | "createCheckpoint";
    config: Record<string, any>;
    enabled: boolean;
  }>;
};

export const INITIAL_SESSION_STATE: SessionState = {
  isSessionMetadataLoading: false,
  allSessionMetadata: [],
  history: [],
  isStreaming: false,
  title: NEW_SESSION_TITLE,
  id: uuidv4(),
  streamAborter: new AbortController(),
  symbols: {},
  mode: "agent",
  isInEdit: false,
  codeBlockApplyStates: {
    states: [],
    curIndex: 0,
  },
  lastSessionId: undefined,
  newestToolbarPreviewForInput: {},
  compactionLoading: {},
  ordinariusExecutionMode: DEFAULT_ORDINARIUS_EXECUTION_MODE,
  ordinariusExpert: DEFAULT_ORDINARIUS_EXPERT,
  ordinariusMultiSequence: null,
  ordinariusRunTrace: { ...INITIAL_ORDINARIUS_RUN_TRACE },
  activePlanFile: null,
  planContent: null,
  planReadyToImplement: false,
  messageQueue: [],
  currentToolCallCount: 0,
  autoContinueEnabled: true,
  checkpoints: [],
  hooks: [],
};

export const sessionSlice = createSlice({
  name: "session",
  initialState: INITIAL_SESSION_STATE,
  reducers: {
    addPromptCompletionPair: (
      state,
      { payload }: PayloadAction<PromptLog[]>,
    ) => {
      if (!state.history.length) {
        return;
      }

      const lastMessage = state.history[state.history.length - 1];

      lastMessage.promptLogs = lastMessage.promptLogs
        ? lastMessage.promptLogs.concat(payload)
        : payload;

      // Inactive thinking for reasoning models when '</think>' tag is not received on request completion
      if (lastMessage.reasoning?.active) {
        lastMessage.reasoning.active = false;
        lastMessage.reasoning.endAt = Date.now();
      }
    },
    setActive: (state) => {
      state.isStreaming = true;
    },
    setIsGatheringContext: (state, { payload }: PayloadAction<boolean>) => {
      const curMessage = state.history.at(-1);
      if (curMessage) {
        curMessage.isGatheringContext = payload;
      }
    },
    clearDanglingMessages: (state) => {
      // This is used during cancellation
      // After the last user or tool message, we can have thinking and or valid assitant message (content or generated tool calls) OR nothing.
      // The only thing allowed after the last assistant message that has either content or generated tool calls
      // is a user or tool message
      if (state.history.length < 2) {
        return;
      }

      const lastUserOrToolIdx = findLastIndex(
        state.history,
        (item) => item.message.role === "tool" || item.message.role === "user",
      );

      let validAssistantMessageIdx = -1;
      for (let i = state.history.length - 1; i > lastUserOrToolIdx; i--) {
        const message = state.history[i];
        const hasGeneratedMsg = message.toolCallStates?.some(
          (toolCallState) => toolCallState.status !== "generating",
        );
        if (message.message.content || hasGeneratedMsg) {
          validAssistantMessageIdx = i;
          // Cancel any tool calls that are dangling and generated
          if (message.toolCallStates) {
            message.toolCallStates.forEach((toolCallState) => {
              if (
                toolCallState.status === "generated" ||
                toolCallState.status === "generating"
              ) {
                toolCallState.status = "canceled";
              }
            });
          }
          break;
        }
      }

      if (validAssistantMessageIdx === -1) {
        const lastMsg = state.history[lastUserOrToolIdx];
        const lastRole = lastMsg.message.role as "user" | "tool";
        if (lastRole === "user") {
          state.mainEditorContentTrigger = lastMsg.editorState;
          state.history = state.history.slice(0, lastUserOrToolIdx);
        } else {
          state.history = state.history.slice(0, lastUserOrToolIdx + 1);
        }
      } else {
        state.history = state.history.slice(0, validAssistantMessageIdx + 1);
      }
    },
    // Trigger value picked up by editor with isMainInput to set its content
    setMainEditorContentTrigger: (
      state,
      action: PayloadAction<JSONContent | undefined>,
    ) => {
      state.mainEditorContentTrigger = action.payload;
    },
    updateFileSymbols: (state, action: PayloadAction<FileSymbolMap>) => {
      state.symbols = {
        ...state.symbols,
        ...action.payload,
      };
    },
    setContextItemsAtIndex: (
      state,
      {
        payload: { index, contextItems },
      }: PayloadAction<{
        index: number;
        contextItems: ChatHistoryItem["contextItems"];
      }>,
    ) => {
      if (state.history[index]) {
        state.history[index].contextItems = contextItems;
      }
    },
    submitEditorAndInitAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        editorState: JSONContent;
      }>,
    ) => {
      const { index, editorState } = payload;

      if (state.history.length && index < state.history.length) {
        // Resubmission - update input message, truncate history after resubmit with new empty response message
        if (index % 2 === 1) {
          console.warn(
            "Corrupted history: resubmitting at odd index, shouldn't happen",
          );
        }
        const historyItem = state.history[index];

        historyItem.message.content = ""; // IMPORTANT - this is quickly updated by resolveEditorContent based on editor state prior to streaming
        historyItem.editorState = payload.editorState;
        historyItem.contextItems = [];

        state.history = state.history.slice(0, index + 1).concat({
          message: {
            id: uuidv4(),
            role: "assistant",
            content: "", // IMPORTANT - this is subsequently updated by response streaming
          },
          contextItems: [],
        });
      } else {
        // New input/response messages
        state.history = state.history.concat([
          {
            message: {
              id: uuidv4(),
              role: "user",
              content: "", // IMPORTANT - this is quickly updated by resolveEditorContent based on editor state prior to streaming
            },
            contextItems: [],
            editorState,
          },
          {
            message: {
              id: uuidv4(),
              role: "assistant",
              content: "", // IMPORTANT - this is subsequently updated by response streaming
            },
            contextItems: [],
          },
        ]);
      }

      state.isStreaming = true;
    },
    truncateHistoryToMessage: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
      }>,
    ) => {
      const { index } = payload;

      if (state.history.length && index < state.history.length) {
        state.codeBlockApplyStates.curIndex = 0;
        state.history = state.history.slice(0, index + 1).concat({
          message: {
            id: uuidv4(),
            role: "assistant",
            content: "", // IMPORTANT - this is subsequently updated by response streaming
          },
          contextItems: [],
        });
        state.inlineErrorMessage = undefined;
        state.isPruned = false;
        state.contextPercentage = undefined;
      }
    },
    deleteMessage: (state, action: PayloadAction<number>) => {
      // Deletes the current assistant message and the previous user message
      state.history.splice(action.payload - 1, 2);
      state.inlineErrorMessage = undefined;
      state.isPruned = false;
      state.contextPercentage = undefined;
    },
    deleteCompaction: (state, action: PayloadAction<number>) => {
      // Removes the conversation summary from the specified message
      const historyItem = state.history[action.payload];
      if (historyItem?.conversationSummary) {
        state.history[action.payload] = {
          ...historyItem,
          conversationSummary: undefined,
        };
      }
    },
    updateHistoryItemAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        updates: Partial<ChatHistoryItemWithMessageId>;
      }>,
    ) => {
      const { index, updates } = payload;
      if (index !== 0 && !state.history[index]) {
        console.error(
          `attempting to update history item at nonexistent index ${index}`,
          updates,
        );
        return;
      }
      state.history[index] = {
        ...state.history[index],
        ...updates,
      };
    },
    addContextItemsAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        contextItems: ContextItemWithId[];
      }>,
    ) => {
      const historyItem = state.history[payload.index];

      if (!historyItem) {
        return;
      }

      historyItem.contextItems = [
        ...historyItem.contextItems,
        ...payload.contextItems,
      ];
    },
    setAppliedRulesAtIndex: (
      state,
      {
        payload,
      }: PayloadAction<{
        index: number;
        appliedRules: RuleMetadata[];
      }>,
    ) => {
      if (state.history[payload.index]) {
        state.history[payload.index].appliedRules = payload.appliedRules;
      }
    },
    setInactive: (state) => {
      const curMessage = state.history.at(-1);

      if (curMessage) {
        curMessage.isGatheringContext = false;
      }

      state.isStreaming = false;
    },
    abortStream: (state) => {
      state.streamAborter.abort();
      state.streamAborter = new AbortController();
    },
    streamUpdate: (state, action: PayloadAction<ChatMessage[]>) => {
      if (state.history.length) {
        for (const message of action.payload) {
          let lastItem = state.history[state.history.length - 1];
          let lastMessage = lastItem.message;

          if (message.role === "thinking" && message.redactedThinking) {
            state.history.push({
              message: {
                role: "thinking",
                content: "internal reasoning is hidden due to safety reasons",
                redactedThinking: message.redactedThinking,
                id: uuidv4(),
              },
              contextItems: [],
            });
            continue;
          }

          const messageContent = message.content
            ? renderChatMessage(message)
            : "";

          // OpenAI-compatible models in agent mode sometimes send
          // all of their data in one message, so we handle that case early.
          if (messageContent && message.role !== "tool") {
            const thinkMatches = messageContent.match(
              /<think>([\s\S]*)<\/think>([\s\S]*)/,
            );
            if (thinkMatches) {
              // The order that they seem to consistently use is:
              //
              // <think>Thinking text</think>
              // Text to show to the user

              lastItem.reasoning = {
                text: thinkMatches[1].trim(),
                startAt: Date.now(),
                endAt: Date.now(),
                active: false,
              };

              // This is the chat message that we should show to the user.
              // We always need to push this even if it is empty,
              // because we cannot attach tool calls to a Thinking message.
              // That would break `messageHasToolCallId`.
              state.history.push({
                message: {
                  role: "assistant",
                  content: thinkMatches[2].trim(),
                  id: uuidv4(),
                },
                contextItems: [],
              });
              lastItem = state.history[state.history.length - 1];
              lastMessage = lastItem.message;

              handleToolCallsInMessage(message, lastItem);

              return;
            }
          }

          // The remainder of this function handles streaming messages
          if (
            lastMessage.role !== message.role ||
            message.role === "tool" // Tool messages should always create new messages
          ) {
            // Create a new message
            const historyItem: ChatHistoryItemWithMessageId = {
              message: {
                ...message,
                content: "", // Start with empty content, let accumulation logic handle it
                id: uuidv4(),
              },
              contextItems: [],
            };
            state.history.push(historyItem);
            lastItem = state.history[state.history.length - 1];
            lastMessage = lastItem.message;
          }

          // Add to the existing message
          if (messageContent) {
            if (messageContent.includes("<think>") && message.role !== "tool") {
              lastItem.reasoning = {
                startAt: Date.now(),
                active: true,
                text: messageContent.replace("<think>", "").trim(),
              };
            } else if (
              lastItem.reasoning?.active &&
              messageContent.includes("</think>")
            ) {
              const [reasoningEnd, answerStart] =
                messageContent.split("</think>");
              lastItem.reasoning.text += reasoningEnd.trimEnd();
              lastItem.reasoning.active = false;
              lastItem.reasoning.endAt = Date.now();
              lastMessage.content += answerStart.trimStart();
            } else if (lastItem.reasoning?.active) {
              if (
                lastItem.reasoning.text.length > 0 ||
                messageContent.trim().length > 0
              ) {
                lastItem.reasoning.text += messageContent;
              }
            } else {
              // Note this only works because new message above
              // was already rendered from parts to string
              if (
                lastMessage.content.length > 0 ||
                messageContent.trim().length > 0
              ) {
                lastMessage.content += messageContent;
              }
            }
          } else if (message.role === "thinking" && message.signature) {
            if (lastMessage.role === "thinking") {
              lastMessage.signature = message.signature;
            }
          } else if (
            message.role === "assistant" &&
            message.toolCalls?.length &&
            lastMessage.role === "assistant"
          ) {
            handleStreamingToolCallUpdates(message, lastItem);
          }

          // Attach Responses API output item id to the current assistant message if present
          // fromResponsesChunk sets message.metadata.responsesOutputItemId when it sees output_item.added for messages
          if (
            message.role === "assistant" &&
            lastMessage.role === "assistant" &&
            message.metadata?.responsesOutputItemId
          ) {
            lastMessage.metadata = lastMessage.metadata || {};
            // Accumulate fc_ IDs for parallel tool calls (OpenAI Responses API)
            if (!lastMessage.metadata.responsesOutputItemIds) {
              lastMessage.metadata.responsesOutputItemIds = [];
            }
            (lastMessage.metadata.responsesOutputItemIds as string[]).push(
              message.metadata.responsesOutputItemId as string,
            );
            // Also keep singular for backwards compatibility
            lastMessage.metadata.responsesOutputItemId = message.metadata
              .responsesOutputItemId as string;
          }

          if (
            message.role === "thinking" &&
            message.reasoning_details &&
            lastMessage.role === "thinking"
          ) {
            lastMessage.reasoning_details = mergeReasoningDetails(
              lastMessage.reasoning_details,
              message.reasoning_details,
            );
          }
        }
      }
    },
    newSession: (state, { payload }: PayloadAction<Session | undefined>) => {
      state.lastSessionId = state.id;

      state.streamAborter.abort();
      state.streamAborter = new AbortController();

      state.isStreaming = false;
      state.symbols = {};

      state.inlineErrorMessage = undefined;
      state.isPruned = false;
      state.contextPercentage = undefined;

      if (payload) {
        state.history = payload.history as any;
        state.title = payload.title;
        state.id = payload.sessionId;
        if (payload.mode) {
          state.mode = payload.mode;
        }
        if (payload.agentId) {
          state.ordinariusExpert = payload.agentId as OrdinariusExpertId;
        } else {
          state.ordinariusExpert = DEFAULT_ORDINARIUS_EXPERT;
        }
      } else {
        state.history = [];
        state.title = NEW_SESSION_TITLE;
        state.id = uuidv4();
        state.ordinariusExpert = DEFAULT_ORDINARIUS_EXPERT;
      }

      state.ordinariusExecutionMode = DEFAULT_ORDINARIUS_EXECUTION_MODE;
      state.ordinariusMultiSequence = null;
      state.ordinariusRunTrace = { ...INITIAL_ORDINARIUS_RUN_TRACE };
    },
    updateSessionTitle: (state, { payload }: PayloadAction<string>) => {
      state.title = payload;
    },
    setIsSessionMetadataLoading: (
      state,
      { payload }: PayloadAction<boolean>,
    ) => {
      state.isSessionMetadataLoading = payload;
    },
    setAllSessionMetadata: (
      state,
      {
        payload,
      }: PayloadAction<(BaseSessionMetadata | RemoteSessionMetadata)[]>,
    ) => {
      state.allSessionMetadata = payload;
    },
    //////////////////////////////////////////////////////////////////////////////////
    // These are for optimistic session metadata updates, especially for History page
    addSessionMetadata: (
      state,
      { payload }: PayloadAction<BaseSessionMetadata>,
    ) => {
      state.allSessionMetadata = [...state.allSessionMetadata, payload];
    },
    updateSessionMetadata: (
      state,
      {
        payload,
      }: PayloadAction<
        {
          sessionId: string;
        } & Partial<BaseSessionMetadata>
      >,
    ) => {
      state.allSessionMetadata = state.allSessionMetadata.map((session) =>
        session.sessionId === payload.sessionId
          ? {
            ...session,
            ...payload,
          }
          : session,
      );
      if (payload.title && payload.sessionId === state.id) {
        state.title = payload.title;
      }
    },
    deleteSessionMetadata: (state, { payload }: PayloadAction<string>) => {
      // Note, should not be allowed to delete current session from chat session
      state.allSessionMetadata = state.allSessionMetadata.filter(
        (session) => session.sessionId !== payload,
      );
    },
    //////////////////////////////////////////////////////////////////////////////////
    addHighlightedCode: (
      state,
      {
        payload,
      }: PayloadAction<{ rangeInFileWithContents: any; edit: boolean }>,
    ) => {
      let contextItems =
        state.history[state.history.length - 1].contextItems ?? [];

      contextItems = contextItems.map((item) => {
        return { ...item, editing: false };
      });

      const { relativePathOrBasename } = findUriInDirs(
        payload.rangeInFileWithContents.filepath,
        window.workspacePaths ?? [],
      );
      const fileName = getUriPathBasename(
        payload.rangeInFileWithContents.filepath,
      );

      const lineNums = `(${payload.rangeInFileWithContents.range.start.line + 1
        }-${payload.rangeInFileWithContents.range.end.line + 1})`;

      contextItems.push({
        name: `${fileName} ${lineNums}`,
        description: relativePathOrBasename,
        id: {
          providerTitle: "code",
          itemId: uuidv4(),
        },
        content: payload.rangeInFileWithContents.contents,
        editing: true,
        editable: true,
        uri: {
          type: "file",
          value: payload.rangeInFileWithContents.filepath,
        },
      });

      state.history[state.history.length - 1].contextItems = contextItems;
    },
    updateApplyState: (state, { payload }: PayloadAction<ApplyState>) => {
      const applyState = state.codeBlockApplyStates.states.find(
        (state) => state.streamId === payload.streamId,
      );

      if (!applyState) {
        state.codeBlockApplyStates.states.push(payload);
      } else {
        applyState.status = payload.status ?? applyState.status;
        applyState.numDiffs = payload.numDiffs ?? applyState.numDiffs;
        applyState.filepath = payload.filepath ?? applyState.filepath;
        applyState.fileContent = payload.fileContent ?? applyState.fileContent;
        applyState.originalFileContent =
          payload.originalFileContent ?? applyState.originalFileContent;
        applyState.toolCallId = payload.toolCallId ?? applyState.toolCallId;
      }

      if (payload.status === "done") {
        state.codeBlockApplyStates.curIndex++;
      }
    },
    resetNextCodeBlockToApplyIndex: (state) => {
      state.codeBlockApplyStates.curIndex = 0;
    },

    // TOOL CALL STATE
    setToolGenerated: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        tools: Tool[];
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );

      if (toolCallState) {
        toolCallState.status = "generated";

        const tool = action.payload.tools.find(
          (t) => t.function.name === toolCallState.toolCall.function.name,
        );
        if (tool) {
          toolCallState.tool = tool;
        }
      }
    },
    updateToolCallOutput: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        contextItems: ContextItem[];
        mcpUiState?: McpUiState;
      }>,
    ) => {
      // Update tool call state and corresponding tool output message
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.output = action.payload.contextItems;
        toolCallState.mcpUiState = action.payload.mcpUiState;
      }
      const toolItem = findChatHistoryItemByToolCallId(
        state.history,
        action.payload.toolCallId,
      );
      if (toolItem) {
        toolItem.message.content = renderContextItems(
          action.payload.contextItems,
        );
        toolItem.contextItems = action.payload.contextItems.map((item) =>
          toolCallCtxItemToCtxItemWithId(item, action.payload.toolCallId),
        );
      }
    },
    setProcessedToolCallArgs: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        newArgs: Record<string, any>;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.processedArgs = action.payload.newArgs;
      }
    },
    cancelToolCall: (
      state,
      action: PayloadAction<{
        toolCallId: string;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.status = "canceled";
      }
    },
    errorToolCall: (
      state,
      action: PayloadAction<{
        toolCallId: string;
        output?: ContextItem[]; // optional for convenience
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.status = "errored";
        if (action.payload.output) {
          toolCallState.output = action.payload.output;
        }
      }
    },
    acceptToolCall: (
      state,
      action: PayloadAction<{
        toolCallId: string;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.status = "done";
      }
    },
    setToolCallCalling: (
      state,
      action: PayloadAction<{
        toolCallId: string;
      }>,
    ) => {
      const toolCallState = findToolCallById(
        state.history,
        action.payload.toolCallId,
      );
      if (toolCallState) {
        toolCallState.status = "calling";
      }
    },
    setMode: (state, action: PayloadAction<MessageModes>) => {
      state.mode = action.payload;
    },
    recordModeSwitch: (
      state,
      action: PayloadAction<{ fromMode: string; toMode: string; explanation?: string }>,
    ) => {
      state.ordinariusRunTrace.modeSwitches.push({
        ...action.payload,
        at: Date.now(),
      });
    },
    setOrdinariusExecutionMode: (
      state,
      action: PayloadAction<OrdinariusExecutionMode>,
    ) => {
      const m = action.payload;
      state.ordinariusExecutionMode = m;
      if (
        m === "MULTI" &&
        (!state.ordinariusMultiSequence ||
          state.ordinariusMultiSequence.length === 0)
      ) {
        state.ordinariusMultiSequence = [...DEFAULT_ORDINARIUS_MULTI_SEQUENCE];
      }
      if (m === "SINGLE" || m === "AUTO") {
        state.ordinariusMultiSequence = null;
      }
    },
    setOrdinariusExpert: (
      state,
      action: PayloadAction<OrdinariusExpertId>,
    ) => {
      state.ordinariusExpert = action.payload;
    },
    setOrdinariusMultiSequence: (
      state,
      action: PayloadAction<OrdinariusExpertId[]>,
    ) => {
      state.ordinariusMultiSequence = action.payload;
    },
    ordinariusRunTraceBegin: (
      state,
      action: PayloadAction<{ correlationId: string }>,
    ) => {
      // No fake seed checklist — Cursor shows To-dos only after update_plan.
      state.ordinariusRunTrace = {
        phase: "running",
        correlationId: action.payload.correlationId,
        headline: "",
        entries: [],
        planSteps: [],
        activeTools: {},
        approvalWaiting: null,
        startedAt: Date.now(),
        endedAt: null,
        exploreStats: { ...INITIAL_EXPLORE_STATS, readPaths: [], editPaths: [] },
        modeSwitches: [],
      };
    },
    ordinariusRunTraceAppend: (
      state,
      action: PayloadAction<{ correlationId: string; event: any }>,
    ) => {
      const t = state.ordinariusRunTrace;
      if (t.phase !== "running") {
        return;
      }
      // Auto-adopt the incoming correlation ID if it differs from the initial one.
      // This handles the race condition where streamNormalInput sets traceBegin
      // with session.id but the viewPane sends events with a different
      // sessionCorrelationId from the gateway envelope.
      if (t.correlationId && t.correlationId !== action.payload.correlationId) {
        t.correlationId = action.payload.correlationId;
      }
      const ev = action.payload.event;
      if (!ev) return;

      if (ev.type === "plan.step") {
        const existing = t.planSteps.findIndex((s: any) => s.step === ev.step);
        if (existing >= 0) {
          t.planSteps[existing] = ev;
        } else {
          t.planSteps.push(ev);
        }
      } else if (ev.type === "plan.update") {
        // Windsurf-style: the gateway forwards the full plan as a list of step
        // strings. Each string may carry an inline status marker, e.g.
        //   "[x] Foo"  / "✓ Foo"  -> done
        //   "[~] Bar"  / "→ Bar"  -> active
        //   "[ ] Baz"  / "- Baz"  -> pending
        // We parse the marker, strip it from the label, and rebuild the plan.
        // Completed steps are preserved across updates (monotonic) so a later
        // marker-less update never "un-checks" finished work.
        const incoming: string[] = Array.isArray(ev.steps) ? ev.steps : [];
        const DONE_RE = /^\s*(?:- \[[xX]\]|\[\s*[xX✓✔]\s*\]|[✓✔☑])\s*/;
        const ACTIVE_RE = /^\s*(?:- \[[~*>]\]|\[\s*[~*>]\s*\]|[→▶])\s*/;
        const PENDING_RE = /^\s*(?:- \[ \]|\[\s*\]|[☐•])\s*/;
        const prevByLabel = new Map<string, OrdinariusPlanStep["status"]>();
        t.planSteps.forEach((s) => prevByLabel.set(s.label, s.status));
        t.planSteps = incoming.map((raw, i): OrdinariusPlanStep => {
          const text = String(raw ?? "").trim();
          let status: OrdinariusPlanStep["status"] = "pending";
          let label = text;
          if (DONE_RE.test(text)) {
            status = "done";
            label = text.replace(DONE_RE, "");
          } else if (ACTIVE_RE.test(text)) {
            status = "active";
            label = text.replace(ACTIVE_RE, "");
          } else if (PENDING_RE.test(text)) {
            status = "pending";
            label = text.replace(PENDING_RE, "");
          }
          label = label.trim() || text;
          // Monotonic completion: never downgrade a step that was already done.
          if (status !== "done" && prevByLabel.get(label) === "done") {
            status = "done";
          }
          return { step: i + 1, label, status };
        });
        if (ev.title && typeof ev.title === "string") {
          const tTitle = ev.title.trim();
          const expl =
            typeof ev.explanation === "string" ? ev.explanation.trim() : "";
          // Prefer real plan name; never keep generic "To-dos" if explanation exists.
          if (tTitle && !/^to-?dos$/i.test(tTitle)) {
            t.headline = tTitle;
          } else if (expl) {
            t.headline = expl;
          } else if (tTitle) {
            t.headline = tTitle;
          }
        } else if (
          typeof ev.explanation === "string" &&
          ev.explanation.trim()
        ) {
          t.headline = ev.explanation.trim();
        }
      } else if (ev.type === "tool.lifecycle") {
        if (ev.phase === "start") {
          t.activeTools[ev.toolId] = { ...ev, startedAt: Date.now() };

          advanceSeedTodos(t.planSteps, "start", ev);

          // === CASCADE NATIVE TOOL INJECTION ===
          // Always attach to the latest *assistant* turn — never create a new
          // assistant after a tool-role message, or Cursor stack mounts below
          // earlier tool cards (Read above Thought).
          let lastAssistant: (typeof state.history)[number] | undefined;
          for (let hi = state.history.length - 1; hi >= 0; hi--) {
            if (state.history[hi].message.role === "assistant") {
              lastAssistant = state.history[hi];
              break;
            }
          }
          if (!lastAssistant) {
            // Backend may buffer text deltas; force an assistant so ToolCallDiv can mount.
            const newAssistantMsg = {
              message: { id: `ast-${Date.now()}`, role: "assistant", content: "" },
              contextItems: [],
              toolCallStates: [],
            } as any;
            state.history.push(newAssistantMsg);
            lastAssistant = state.history.at(-1);
          }

          if (lastAssistant && lastAssistant.message.role === "assistant") {
            const exists = lastAssistant.toolCallStates?.some((s: any) => s.toolCallId === ev.toolId);
            if (!exists) {
              // Parse args for FunctionSpecificToolCallDiv components
              let parsed: any = {};
              try {
                parsed = typeof ev.args === "string" ? JSON.parse(ev.args) : (ev.args || {});
              } catch { parsed = {}; }

              // Windsurf: freeze NL that arrived since the previous tool bookmark.
              const fullContent = renderChatMessage(lastAssistant.message);
              const prevMark = lastContentMark(
                (lastAssistant.toolCallStates || []) as {
                  toolCallId: string;
                  contentMark?: number;
                }[],
              );
              const narrationBefore = snapshotNarrationBefore(
                fullContent,
                prevMark,
              );
              const contentMark = fullContent.length;

              const mockToolCall = {
                id: ev.toolId,
                type: "function" as const,
                function: {
                  name: ev.toolName || ev.name || "ide_backend_orchestrator",
                  arguments: typeof ev.args === "string" ? ev.args : JSON.stringify(ev.args || {}),
                }
              };
              const mockState = {
                status: "calling" as const,
                toolCall: mockToolCall,
                toolCallId: ev.toolId,
                parsedArgs: parsed,
                processedArgs: {
                  ...parsed,
                  // Diff cards: prior body + proposed body (Cascade write / find-replace)
                  editingFileContents:
                    parsed.originalContent ??
                    parsed.originalFileContent ??
                    parsed.old_string ??
                    "",
                  newFileContents:
                    parsed.new_string ??
                    parsed.contents ??
                    parsed.content ??
                    "",
                  fileUri: parsed.filepath || parsed.path || "",
                  filepath: parsed.filepath || parsed.path || "",
                },
                narrationBefore,
                contentMark,
              } as any;

              if (!lastAssistant.toolCallStates) lastAssistant.toolCallStates = [];
              lastAssistant.toolCallStates.push(mockState);

              if (!(lastAssistant.message as any).toolCalls) {
                (lastAssistant.message as any).toolCalls = [];
              }
              (lastAssistant.message as any).toolCalls.push(mockToolCall);
            }
          }
        } else if (t.activeTools[ev.toolId]) {
          t.activeTools[ev.toolId].phase = ev.phase;
          // Merge late args/toolName if provided on end
          if (ev.toolName) {
            t.activeTools[ev.toolId].toolName = ev.toolName;
          }
          if (ev.args !== undefined) {
            t.activeTools[ev.toolId].args = ev.args;
          }

          if (ev.phase === "end" || ev.phase === "error") {
            const tool = t.activeTools[ev.toolId];
            t.exploreStats = bumpExploreStats(t.exploreStats || { ...INITIAL_EXPLORE_STATS, readPaths: [], editPaths: [] }, tool);
            if (ev.phase === "end") {
              advanceSeedTodos(t.planSteps, "end", tool);
            }
          }

          // === LIVE STDOUT (command_output → tool.lifecycle phase:output) ===
          if (ev.phase === "output" && ev.result) {
            for (let hi = state.history.length - 1; hi >= 0; hi--) {
              const item = state.history[hi];
              const stateObj = item.toolCallStates?.find(
                (s: any) => s.toolCallId === ev.toolId,
              );
              if (!stateObj) {
                continue;
              }
              const chunk = String(ev.result);
              if (!stateObj.output || stateObj.output.length === 0) {
                stateObj.output = [
                  {
                    content: chunk,
                    name: "Terminal",
                    description: "Live Output",
                    id: { providerTitle: "tool", itemId: ev.toolId },
                  } as any,
                ];
              } else {
                const term =
                  stateObj.output.find(
                    (o: any) =>
                      o.name === "Terminal" ||
                      o.name === "Output" ||
                      o.name === "stdout",
                  ) || stateObj.output[0];
                term.name = "Terminal";
                term.content = (term.content || "") + chunk;
              }
              break;
            }
          }

          // === CASCADE NATIVE TOOL RESOLUTION ===
          if (ev.phase === "end" || ev.phase === "error") {
            // Search all assistants — tool messages may sit after the owner turn.
            let stateObj: any;
            for (let hi = state.history.length - 1; hi >= 0; hi--) {
              const item = state.history[hi];
              if (item.message.role !== "assistant" || !item.toolCallStates) {
                continue;
              }
              stateObj = item.toolCallStates.find(
                (s: any) => s.toolCallId === ev.toolId,
              );
              if (stateObj) break;
            }
            if (stateObj) {
              stateObj.status = ev.phase === "end" ? "done" : "errored";
              if (ev.result) {
                const toolName = String(
                  stateObj.toolCall?.function?.name || ev.toolName || "",
                );
                const isTerminal =
                  /terminal|run_terminal|ide_terminal|bash|shell/i.test(
                    toolName,
                  );
                const outName = isTerminal ? "Terminal" : "Output";
                if (!stateObj.output || stateObj.output.length === 0) {
                  stateObj.output = [{
                    content: String(ev.result),
                    name: outName,
                    description: "Backend Result",
                    id: { providerTitle: "tool", itemId: ev.toolId }
                  } as any];
                } else if (isTerminal) {
                  const term =
                    stateObj.output.find(
                      (o: any) =>
                        o.name === "Terminal" ||
                        o.name === "Output" ||
                        o.name === "stdout",
                    ) || stateObj.output[0];
                  term.name = "Terminal";
                  const endText = String(ev.result);
                  if (endText.length >= String(term.content || "").length) {
                    term.content = endText;
                  }
                }

                if (!state.history.some(
                  (h) =>
                    h.message.role === "tool" &&
                    (h.message as any).toolCallId === ev.toolId,
                )) {
                  state.history.push({
                    message: {
                      id: String(Date.now()),
                      role: "tool",
                      content: String(ev.result),
                      toolCallId: ev.toolId
                    },
                    contextItems: stateObj.output,
                  } as any);
                }
              }
            }
          }
        }
      } else if (ev.type === "mode.switch") {
        const fromMode = ev.fromMode || state.mode;
        const toMode = ev.toMode || ev.mode || "agent";
        if (fromMode !== toMode) {
          t.modeSwitches.push({
            fromMode: String(fromMode),
            toMode: String(toMode),
            explanation: ev.explanation,
            at: Date.now(),
          });
          state.mode = toMode;
        }
      } else if (ev.type === "code.diff_preview") {
        const fp = (ev as any).filepath || "";
        const summary = (ev as any).summary || "Diff preview";
        t.entries.push({
          at: Date.now(),
          text: fp ? `${summary}: ${fp}` : summary,
          type: "code.diff_preview",
        });
        if (t.entries.length > ORDINARIUS_TRACE_MAX_ENTRIES) {
          t.entries.splice(0, t.entries.length - ORDINARIUS_TRACE_MAX_ENTRIES);
        }
        if (t.planSteps.length === 0 && !t.headline) {
          t.headline = summary;
        }
        if (fp) {
          // Soft apply-state so Review strip can surface the file while patch streams
          const streamId = `diff-preview-${fp}`;
          const existing = state.codeBlockApplyStates.states.find(
            (s) => s.streamId === streamId,
          );
          if (!existing) {
            state.codeBlockApplyStates.states.push({
              streamId,
              filepath: fp,
              status: "streaming",
              numDiffs: 1,
            });
          } else if (existing.status !== "done") {
            existing.status = "streaming";
            existing.filepath = fp;
          }
        }
      } else if (ev.type === "system.approval_waiting") {
        t.approvalWaiting = { reason: ev.reason };
      } else if (ev.type === "orchestration.log" || ev.type === "model.text_delta") {
        const line = (ev.message || ev.delta || "").trim();
        if (line) {
          t.entries.push({ at: Date.now(), text: line, type: ev.type });
          if (t.entries.length > ORDINARIUS_TRACE_MAX_ENTRIES) {
            t.entries.splice(0, t.entries.length - ORDINARIUS_TRACE_MAX_ENTRIES);
          }
          // Never clobber Cursor Build title once plan.update set real steps.
          if (t.planSteps.length === 0 && !t.headline) {
            t.headline = line.length > 120 ? `${line.slice(0, 117)}…` : line;
          }
        }
      }
    },
    ordinariusRunTraceFinish: (
      state,
      action: PayloadAction<{ correlationId: string; ok: boolean }>,
    ) => {
      const t = state.ordinariusRunTrace;
      if (t.correlationId !== action.payload.correlationId) {
        return;
      }
      t.phase = action.payload.ok ? "complete" : "error";
      t.endedAt = Date.now();

      // ═══ Resolve dangling spinners ═══
      // A tool card stays in the "calling" state forever if its `end` event
      // never arrived (or arrived with a mismatched toolId). On run completion
      // NOTHING should still be spinning, so force-resolve any leftover active
      // tools and any unresolved toolCallStates in the assistant turns.
      // exploreStats / planSteps stay — Cursor "Explored…" + To-dos persist.
      const leftoverDone = action.payload.ok ? "done" : "errored";
      for (const id of Object.keys(t.activeTools)) {
        const tool = t.activeTools[id];
        if (tool.phase === "start" || tool.phase === "output") {
          tool.phase = action.payload.ok ? "end" : "error";
          t.exploreStats = bumpExploreStats(
            t.exploreStats || {
              ...INITIAL_EXPLORE_STATS,
              readPaths: [],
              editPaths: [],
            },
            tool,
          );
        }
      }
      t.activeTools = {};
      for (const item of state.history) {
        if (item.message.role !== "assistant" || !item.toolCallStates) { continue; }
        for (const s of item.toolCallStates as any[]) {
          if (s.status === "calling" || s.status === "generating") {
            s.status = leftoverDone;
          }
        }
      }
      // Seed checklist: successful run → all steps done (Accept is separate).
      if (action.payload.ok && t.planSteps.length) {
        completeSeedTodos(t.planSteps);
      }
    },
    ordinariusRunTraceDismiss: (state) => {
      state.ordinariusRunTrace = { ...INITIAL_ORDINARIUS_RUN_TRACE };
    },
    setIsInEdit: (state, action: PayloadAction<boolean>) => {
      state.isInEdit = action.payload;
    },
    setHasReasoningEnabled: (state, action: PayloadAction<boolean>) => {
      state.hasReasoningEnabled = action.payload;
    },
    setNewestToolbarPreviewForInput: (
      state,
      {
        payload,
      }: PayloadAction<{
        inputId: string;
        contextItemId: string;
      }>,
    ) => {
      state.newestToolbarPreviewForInput[payload.inputId] =
        payload.contextItemId;
    },
    setCompactionLoading: (
      state,
      action: PayloadAction<{ index: number; loading: boolean }>,
    ) => {
      const { index, loading } = action.payload;
      if (loading) {
        state.compactionLoading[index] = true;
      } else {
        delete state.compactionLoading[index];
      }
    },
    setInlineErrorMessage: (
      state,
      action: PayloadAction<SessionState["inlineErrorMessage"]>,
    ) => {
      state.inlineErrorMessage = action.payload;
    },
    setIsPruned: (state, action: PayloadAction<boolean>) => {
      state.isPruned = action.payload;
    },
    setContextPercentage: (state, action: PayloadAction<number>) => {
      state.contextPercentage = action.payload;
    },
    // Plan Mode actions (Windsurf Cascade parity)
    setActivePlanFile: (state, action: PayloadAction<string | null>) => {
      state.activePlanFile = action.payload;
    },
    setPlanContent: (state, action: PayloadAction<string | null>) => {
      state.planContent = action.payload;
    },
    setPlanReadyToImplement: (state, action: PayloadAction<boolean>) => {
      state.planReadyToImplement = action.payload;
    },
    clearPlanState: (state) => {
      state.activePlanFile = null;
      state.planContent = null;
      state.planReadyToImplement = false;
    },
    // Queued Messages actions (Windsurf Cascade parity)
    enqueueMessage: (state, action: PayloadAction<string>) => {
      state.messageQueue.push({
        content: action.payload,
        timestamp: Date.now(),
      });
    },
    dequeueMessage: (state) => {
      state.messageQueue.shift();
    },
    clearMessageQueue: (state) => {
      state.messageQueue = [];
    },
    // Auto-Continue actions (Windsurf Cascade parity - 20+ tool calls)
    incrementToolCallCount: (state) => {
      state.currentToolCallCount += 1;
    },
    resetToolCallCount: (state) => {
      state.currentToolCallCount = 0;
    },
    setAutoContinueEnabled: (state, action: PayloadAction<boolean>) => {
      state.autoContinueEnabled = action.payload;
    },
    // Named Checkpoints actions (Windsurf Cascade parity)
    createCheckpoint: (state, action: PayloadAction<{ name: string }>) => {
      state.checkpoints.push({
        id: uuidv4(),
        name: action.payload.name,
        historyIndex: state.history.length - 1,
        timestamp: Date.now(),
      });
    },
    deleteCheckpoint: (state, action: PayloadAction<string>) => {
      state.checkpoints = state.checkpoints.filter(cp => cp.id !== action.payload);
    },
    revertToCheckpoint: (state, action: PayloadAction<string>) => {
      const checkpoint = state.checkpoints.find(cp => cp.id === action.payload);
      if (checkpoint && checkpoint.historyIndex < state.history.length) {
        state.history = state.history.slice(0, checkpoint.historyIndex + 1);
        // Remove checkpoints after this one
        state.checkpoints = state.checkpoints.filter(
          cp => cp.historyIndex <= checkpoint.historyIndex
        );
      }
    },
    clearCheckpoints: (state) => {
      state.checkpoints = [];
    },
    // Cascade Hooks actions (Windsurf parity)
    addHook: (state, action: PayloadAction<SessionState["hooks"][0]>) => {
      state.hooks.push(action.payload);
    },
    updateHook: (state, action: PayloadAction<{ id: string; updates: Partial<SessionState["hooks"][0]> }>) => {
      const { id, updates } = action.payload;
      state.hooks = state.hooks.map(hook => 
        hook.id === id ? { ...hook, ...updates } : hook
      );
    },
    deleteHook: (state, action: PayloadAction<string>) => {
      state.hooks = state.hooks.filter(hook => hook.id !== action.payload);
    },
    toggleHook: (state, action: PayloadAction<string>) => {
      state.hooks = state.hooks.map(hook =>
        hook.id === action.payload ? { ...hook, enabled: !hook.enabled } : hook
      );
    },
  },
  selectors: {
    selectIsGatheringContext: (state) => {
      const curHistoryItem = state.history.at(-1);
      return curHistoryItem?.isGatheringContext || false;
    },
  },
  extraReducers: (builder) => {
    addPassthroughCases(builder, [streamResponseThunk]);
  },
});

function addPassthroughCases(
  builder: ActionReducerMapBuilder<SessionState>,
  thunks: AsyncThunk<any, any, any>[],
) {
  thunks.forEach((thunk) => {
    builder
      .addCase(thunk.fulfilled, (_state, _action) => { })
      .addCase(thunk.rejected, (_state, _action) => { })
      .addCase(thunk.pending, (_state, _action) => { });
  });
}

export const selectApplyStateByStreamId = createSelector(
  [
    (state: RootState) => state.session.codeBlockApplyStates.states,
    (_state: RootState, streamId?: string) => streamId,
  ],
  (states, streamId) => {
    return states.find((state) => state.streamId === streamId);
  },
);

export const selectApplyStateByToolCallId = createSelector(
  [
    (state: RootState) => state.session.codeBlockApplyStates.states,
    (_state: RootState, toolCallId?: string) => toolCallId,
  ],
  (states, toolCallId) => {
    if (toolCallId) {
      return states.find((state) => state.toolCallId === toolCallId);
    }
  },
);

export const {
  updateFileSymbols,
  setContextItemsAtIndex,
  addContextItemsAtIndex,
  setAppliedRulesAtIndex,
  setInactive,
  streamUpdate,
  newSession,
  updateSessionTitle,
  addHighlightedCode,
  addPromptCompletionPair,
  setActive,
  submitEditorAndInitAtIndex,
  truncateHistoryToMessage,
  updateHistoryItemAtIndex,
  clearDanglingMessages,
  setMainEditorContentTrigger,
  deleteMessage,
  deleteCompaction,
  setIsGatheringContext,
  resetNextCodeBlockToApplyIndex,
  updateApplyState,
  abortStream,
  setToolCallCalling,
  cancelToolCall,
  errorToolCall,
  acceptToolCall,
  setToolGenerated,
  updateToolCallOutput,
  setProcessedToolCallArgs,
  setMode,
  recordModeSwitch,
  setOrdinariusExecutionMode,
  setOrdinariusExpert,
  setOrdinariusMultiSequence,
  ordinariusRunTraceBegin,
  ordinariusRunTraceAppend,
  ordinariusRunTraceFinish,
  ordinariusRunTraceDismiss,
  setIsSessionMetadataLoading,
  setAllSessionMetadata,
  addSessionMetadata,
  updateSessionMetadata,
  deleteSessionMetadata,
  setNewestToolbarPreviewForInput,
  setIsInEdit,
  setHasReasoningEnabled,
  setInlineErrorMessage,
  setIsPruned,
  setContextPercentage,
  setCompactionLoading,
  setActivePlanFile,
  setPlanContent,
  setPlanReadyToImplement,
  clearPlanState,
  enqueueMessage,
  dequeueMessage,
  clearMessageQueue,
  incrementToolCallCount,
  resetToolCallCount,
  setAutoContinueEnabled,
  createCheckpoint,
  deleteCheckpoint,
  revertToCheckpoint,
  clearCheckpoints,
  addHook,
  updateHook,
  deleteHook,
  toggleHook,
} = sessionSlice.actions;

export const { selectIsGatheringContext } = sessionSlice.selectors;

export default sessionSlice.reducer;

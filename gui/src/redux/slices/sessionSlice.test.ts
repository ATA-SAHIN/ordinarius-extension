import { ChatMessage } from "core";
import { renderChatMessage } from "core/util/messageContent";
import { v4 as uuidv4 } from "uuid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToolCallDeltaToState } from "../../util/toolCallState";
import { ChatHistoryItemWithMessageId, sessionSlice } from "./sessionSlice";

// Mock dependencies
vi.mock("uuid");
vi.mock("core/util/messageContent");
vi.mock("../../util/toolCallState");

const mockUuidv4 = vi.mocked(uuidv4);
const mockRenderChatMessage = vi.mocked(renderChatMessage);
const mockAddToolCallDeltaToState = vi.mocked(addToolCallDeltaToState);

describe("sessionSlice streamUpdate", () => {
  beforeEach(() => {
    // Reset mocks before each test
    vi.clearAllMocks();

    // Mock uuidv4 to return predictable values
    let callCount = 0;
    mockUuidv4.mockImplementation(() => `mock-uuid-${++callCount}`);

    // Mock renderChatMessage to return content as is
    mockRenderChatMessage.mockImplementation((message: ChatMessage) => {
      if (typeof message.content === "string") {
        return message.content;
      }
      return "";
    });

    // Mock addToolCallDeltaToState
    mockAddToolCallDeltaToState.mockImplementation((delta, state) => {
      return {
        status: "generating" as const,
        toolCall: {
          id: delta.id || "mock-tool-id",
          type: "function" as const,
          function: {
            name: delta.function?.name || "mock-function",
            arguments: delta.function?.arguments || "{}",
          },
        },
        toolCallId: delta.id || "mock-tool-id",
        parsedArgs: {},
      };
    });
  });

  const createInitialState = () => ({
    lastSessionId: undefined,
    allSessionMetadata: [],
    history: [
      {
        message: {
          role: "user" as const,
          content: "This is a test.",
          id: "initial-user-message",
        },
        contextItems: [],
      },
    ] as ChatHistoryItemWithMessageId[],
    isStreaming: false,
    title: "Test Session",
    id: "test-session-id",
    streamAborter: new AbortController(),
    symbols: {},
    mode: "chat" as const,
    isInEdit: false,
    codeBlockApplyStates: {
      states: [],
      curIndex: 0,
    },
    newestToolbarPreviewForInput: {},
    isSessionMetadataLoading: false,
    compactionLoading: {},
    ordinariusExecutionMode: "SINGLE" as const,
    ordinariusExpert: "RA" as const,
    ordinariusMultiSequence: null,
    ordinariusRunTrace: {
      phase: "idle" as const,
      correlationId: null,
      headline: "",
      entries: [],
      planSteps: [],
      activeTools: {},
      approvalWaiting: null,
      startedAt: null,
      endedAt: null,
      exploreStats: {
        filesRead: 0,
        searches: 0,
        filesEdited: 0,
        readPaths: [],
        editPaths: [],
      },
      modeSwitches: [],
    },
    // Windsurf Cascade parity fields
    activePlanFile: null,
    planContent: null,
    planReadyToImplement: false,
    messageQueue: [],
    currentToolCallCount: 0,
    autoContinueEnabled: true,
    checkpoints: [],
    hooks: [],
  });

  describe("Basic Chat Message", () => {
    it("should append assistant message to history", () => {
      const initialState = createInitialState();
      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "Here is a response to your message without thinking.",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe(
        "Here is a response to your message without thinking.",
      );
      expect(newState.history[1].message.id).toBe("mock-uuid-1");
      expect(newState.history[1].contextItems).toEqual([]);
    });
  });

  describe("Chat Message With Thinking", () => {
    it("should split thinking and assistant content correctly", () => {
      const initialState = createInitialState();
      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content:
              "<think>I should send the user a response.</think> Here is a response to your message with thinking.",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);

      // Check reasoning
      expect(newState.history[0].reasoning?.text).toBe(
        "I should send the user a response.",
      );

      // Check assistant message
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe(
        "Here is a response to your message with thinking.",
      );
      expect(newState.history[1].message.id).toBe("mock-uuid-1");
    });
  });

  describe("Tool Call With Response", () => {
    it("should handle tool call followed by tool response and assistant message", () => {
      const initialState = createInitialState();
      const toolCallAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "<think>I should use a tool call.</think>",
            toolCalls: [
              {
                id: "1234",
                type: "function" as const,
                function: {
                  name: "builtin_ls",
                  arguments: '{"dirPath":".","recursive":false}',
                },
              },
            ],
          },
        ],
      };

      let newState = sessionSlice.reducer(initialState, toolCallAction);
      expect(newState.history).toHaveLength(2);

      // Check reasoning
      expect(newState.history[0].reasoning?.text).toBe(
        "I should use a tool call.",
      );

      // Check generating message
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe("");
      expect(newState.history[1].toolCallStates?.[0]?.status).toBe(
        "generating",
      );
      expect(newState.history[1].toolCallStates?.[0]?.toolCallId).toBe("1234");

      const toolResponseAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "tool" as const,
            toolCallId: "1234",
            content: "foo.txt\nbar.txt\nexample.php",
          },
          {
            role: "assistant" as const,
            content: "I see, the tool found 3 files.",
          },
        ],
      };
      newState = sessionSlice.reducer(newState, toolResponseAction);
      expect(newState.history).toHaveLength(4);

      // Check tool message
      expect(newState.history[2].message.role).toBe("tool");
      expect(newState.history[2].message.content).toBe(
        "foo.txt\nbar.txt\nexample.php",
      );
      expect((newState.history[2].message as any).toolCallId).toBe("1234");

      // Check final assistant message
      expect(newState.history[3].message.role).toBe("assistant");
      expect(newState.history[3].message.content).toBe(
        "I see, the tool found 3 files.",
      );
    });
  });

  describe("Tool Call With Streaming Response", () => {
    it("should handle streaming assistant response after tool call", () => {
      const initialState = createInitialState();
      const toolCallAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "<think>I should use a tool call.</think>",
            toolCalls: [
              {
                id: "1234",
                type: "function" as const,
                function: {
                  name: "builtin_ls",
                  arguments: '{"dirPath":".","recursive":false}',
                },
              },
            ],
          },
        ],
      };

      let newState = sessionSlice.reducer(initialState, toolCallAction);
      expect(newState.history).toHaveLength(2);

      // Check reasoning
      expect(newState.history[0].reasoning?.text).toBe(
        "I should use a tool call.",
      );

      // Check generating message
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe("");
      expect(newState.history[1].toolCallStates?.[0]?.status).toBe(
        "generating",
      );
      expect(newState.history[1].toolCallStates?.[0]?.toolCallId).toBe("1234");

      const toolResponseAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "tool" as const,
            toolCallId: "1234",
            content: "foo.txt\nbar.txt\nexample.php",
          },
          {
            role: "assistant" as const,
            content: "<think>",
          },
          {
            role: "assistant" as const,
            content: "Good, ",
          },
          {
            role: "assistant" as const,
            content: "I received a list",
          },
          {
            role: "assistant" as const,
            content: " of files.",
          },
          {
            role: "assistant" as const,
            content: "</think>",
          },
          {
            role: "assistant" as const,
            content: "\n",
          },
          {
            role: "assistant" as const,
            content: "I see, ",
          },
          {
            role: "assistant" as const,
            content: "the tool ",
          },
          {
            role: "assistant" as const,
            content: "found 3 ",
          },
          {
            role: "assistant" as const,
            content: "files.",
          },
        ],
      };

      newState = sessionSlice.reducer(newState, toolResponseAction);

      expect(newState.history).toHaveLength(4);

      // Check tool message
      expect(newState.history[2].message.role).toBe("tool");
      expect(newState.history[2].message.content).toBe(
        "foo.txt\nbar.txt\nexample.php",
      );

      // Check response message
      expect(newState.history[3].message.role).toBe("assistant");
      expect(newState.history[3].message.content).toBe(
        "I see, the tool found 3 files.",
      );
      expect(newState.history[3].reasoning?.text).toBe(
        "Good, I received a list of files.",
      );
      expect(newState.history[3].reasoning?.active).toBe(false);
    });
  });

  describe("Edge Cases", () => {
    it("should handle empty history gracefully", () => {
      const initialState = createInitialState();
      initialState.history = [];

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "Hello",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      // Should not crash and history should remain empty
      expect(newState.history).toHaveLength(0);
    });

    it("should handle redacted thinking messages", () => {
      const initialState = createInitialState();
      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "thinking" as const,
            content: "This should be hidden",
            redactedThinking: true,
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.role).toBe("thinking");
      expect(newState.history[1].message.content).toBe(
        "internal reasoning is hidden due to safety reasons",
      );
      expect((newState.history[1].message as any).redactedThinking).toBe(true);
    });

    it("should handle signature updates for thinking messages", () => {
      const initialState = createInitialState();
      // First add a thinking message
      initialState.history.push({
        message: {
          role: "thinking",
          content: "Some thinking",
          id: "thinking-message",
        },
        contextItems: [],
      });

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "thinking" as const,
            signature: "test-signature",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect((newState.history[1].message as any).signature).toBe(
        "test-signature",
      );
    });

    it("should accumulate content for same role messages", () => {
      const initialState = createInitialState();
      // Add an assistant message first
      initialState.history.push({
        message: {
          role: "assistant",
          content: "Hello ",
          id: "assistant-message",
        },
        contextItems: [],
      });

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "world!",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.content).toBe("Hello world!");
    });

    it("should handle basic tool call streaming", () => {
      const initialState = createInitialState();
      const toolCallId = "call_123";

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "",
            toolCalls: [
              {
                id: toolCallId,
                type: "function" as const,
                function: {
                  name: "test_tool",
                  arguments: '{"arg":"value"}',
                },
              },
            ],
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].toolCallStates).toHaveLength(1);
    });
  });

  describe("ordinariusRunTraceAppend — plan.update (Cascade Todo panel)", () => {
    const CID = "test-correlation";

    const beginRunning = () => {
      const initialState = createInitialState();
      return sessionSlice.reducer(initialState, {
        type: "session/ordinariusRunTraceBegin",
        payload: { correlationId: CID },
      });
    };

    it("does not seed fake To-dos on ordinariusRunTraceBegin", () => {
      const state = beginRunning();
      expect(state.ordinariusRunTrace.phase).toBe("running");
      expect(state.ordinariusRunTrace.planSteps).toHaveLength(0);
      expect(state.ordinariusRunTrace.headline).toBe("");
    });

    it("bookmarks narrationBefore from assistant content at tool start", () => {
      let state = beginRunning();
      // Assistant already narrated before the first tool
      state = {
        ...state,
        history: [
          ...state.history,
          {
            message: {
              role: "assistant" as const,
              content: "Dosyayı yazıyorum.",
              id: "ast-1",
            },
            contextItems: [],
            toolCallStates: [],
          },
        ],
      };
      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "tool.lifecycle",
            phase: "start",
            toolId: "w1",
            toolName: "ide_file_editor",
            args: { action: "request_write", filepath: "a.txt" },
          },
        },
      });
      const t0 = state.history.at(-1)!.toolCallStates![0];
      expect(t0.narrationBefore).toBe("Dosyayı yazıyorum.");
      expect(t0.contentMark).toBe("Dosyayı yazıyorum.".length);

      // More narration before the second tool (immutable history update)
      const prevAst = state.history.at(-1)!;
      state = {
        ...state,
        history: [
          ...state.history.slice(0, -1),
          {
            ...prevAst,
            message: {
              ...prevAst.message,
              content: "Dosyayı yazıyorum. Şimdi geri okuyorum.",
            },
          },
        ],
      };
      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "tool.lifecycle",
            phase: "start",
            toolId: "r1",
            toolName: "ide_file_editor",
            args: { action: "request_read", filepath: "a.txt" },
          },
        },
      });
      const tools = state.history.at(-1)!.toolCallStates!;
      expect(tools).toHaveLength(2);
      expect(tools[1].narrationBefore).toBe("Şimdi geri okuyorum.");
    });

    it("leaves planSteps empty when tools run before update_plan", () => {
      let state = beginRunning();
      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "tool.lifecycle",
            phase: "start",
            toolId: "w1",
            toolName: "ide_file_editor",
            name: "write",
            args: { action: "request_write", filepath: "a.txt" },
          },
        },
      });
      expect(state.ordinariusRunTrace.planSteps).toHaveLength(0);
    });

    it("uses explanation as Build title when title is generic To-dos", () => {
      let state = beginRunning();
      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "plan.update",
            title: "To-dos",
            explanation: "Cursor Exploring + Thinking parity",
            steps: [
              "[ ] Build CursorAgentStack with Exploring and Thinking panels",
              "→ Wire tool split so reads stay in Exploring",
            ],
          },
        },
      });
      expect(state.ordinariusRunTrace.headline).toBe(
        "Cursor Exploring + Thinking parity",
      );
      expect(state.ordinariusRunTrace.planSteps[0].label).toContain(
        "Build CursorAgentStack",
      );
    });

    const appendPlan = (state: any, steps: string[], title?: string) =>
      sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: { v: 1, type: "plan.update", title, steps },
        },
      });

    it("parses status markers and strips them from labels", () => {
      const state = appendPlan(beginRunning(), [
        "[x] Wire reducer",
        "✓ Add protocol type",
        "[~] Build auto-continue",
        "→ Lint loop",
        "[ ] Verify end-to-end",
        "Plain pending step",
      ]);

      const steps = state.ordinariusRunTrace.planSteps;
      expect(steps).toHaveLength(6);
      expect(steps[0]).toMatchObject({ step: 1, label: "Wire reducer", status: "done" });
      expect(steps[1]).toMatchObject({ label: "Add protocol type", status: "done" });
      expect(steps[2]).toMatchObject({ label: "Build auto-continue", status: "active" });
      expect(steps[3]).toMatchObject({ label: "Lint loop", status: "active" });
      expect(steps[4]).toMatchObject({ label: "Verify end-to-end", status: "pending" });
      expect(steps[5]).toMatchObject({ label: "Plain pending step", status: "pending" });
    });

    it("preserves completed steps across updates (monotonic, never un-checks)", () => {
      let state = appendPlan(beginRunning(), ["[x] Step A", "[~] Step B"]);
      expect(state.ordinariusRunTrace.planSteps[0].status).toBe("done");

      // A later marker-less update for the same labels must NOT downgrade "done".
      state = appendPlan(state, ["Step A", "Step B", "Step C"]);
      const steps = state.ordinariusRunTrace.planSteps;
      expect(steps).toHaveLength(3);
      expect(steps[0]).toMatchObject({ label: "Step A", status: "done" });
      expect(steps[1]).toMatchObject({ label: "Step B", status: "pending" });
      expect(steps[2]).toMatchObject({ label: "Step C", status: "pending" });
    });

    it("sets the trace headline from the plan title", () => {
      const state = appendPlan(beginRunning(), ["[ ] Do thing"], "My Plan");
      expect(state.ordinariusRunTrace.headline).toBe("My Plan");
    });

    it("ignores plan.update when no run is active (phase !== running)", () => {
      const initialState = createInitialState();
      const state = appendPlan(initialState, ["[ ] Should be dropped"]);
      expect(state.ordinariusRunTrace.planSteps).toHaveLength(0);
    });
  });

  describe("ordinariusRunTrace — exploreStats", () => {
    const CID = "explore-cid";

    it("counts unique reads and searches; survives finish clearing activeTools", () => {
      let state = sessionSlice.reducer(createInitialState(), {
        type: "session/ordinariusRunTraceBegin",
        payload: { correlationId: CID },
      });

      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "tool.lifecycle",
            phase: "start",
            toolId: "r1",
            toolName: "read_file",
            args: { filepath: "/a/Foo.tsx" },
          },
        },
      });
      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "tool.lifecycle",
            phase: "end",
            toolId: "r1",
          },
        },
      });
      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "tool.lifecycle",
            phase: "start",
            toolId: "g1",
            toolName: "grep_search",
            args: { query: "TodosCard" },
          },
        },
      });
      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceAppend",
        payload: {
          correlationId: CID,
          event: {
            v: 1,
            type: "tool.lifecycle",
            phase: "end",
            toolId: "g1",
          },
        },
      });

      expect(state.ordinariusRunTrace.exploreStats.filesRead).toBe(1);
      expect(state.ordinariusRunTrace.exploreStats.searches).toBe(1);

      state = sessionSlice.reducer(state, {
        type: "session/ordinariusRunTraceFinish",
        payload: { correlationId: CID, ok: true },
      });
      expect(Object.keys(state.ordinariusRunTrace.activeTools)).toHaveLength(0);
      expect(state.ordinariusRunTrace.exploreStats.filesRead).toBe(1);
      expect(state.ordinariusRunTrace.exploreStats.searches).toBe(1);
    });
  });
});

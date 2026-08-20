import { ToIdeFromWebviewOrCoreProtocol } from "./ide";
import { ToWebviewFromIdeOrCoreProtocol } from "./webview";

import type {
  RunExpertBridgePayload,
  RunExpertBridgeResult,
} from "../ordinarius/expertSession";
import {
  AcceptOrRejectDiffPayload,
  AddToChatPayload,
  ApplyState,
  ApplyToFilePayload,
  ContextItemWithId,
  HighlightedCodePayload,
  MessageContent,
  RangeInFile,
  RangeInFileWithContents,
  SetCodeToEditPayload,
  ShowFilePayload,
} from "../";

/** Cascade-style execution stream (NDJSON + `ordinariusRunProgress`). SSOT lives here so packaged `@continuedev/core` always resolves. */
export const ORDINARIUS_EXECUTION_EVENT_VERSION = 1 as const;

export type OrdinariusExecutionEventV = typeof ORDINARIUS_EXECUTION_EVENT_VERSION;

type OrdinariusExecutionEventMeta = {
  seq?: number;
  eventId?: string;
  correlationId?: string;
  ts?: string;
};

export type OrdinariusExecutionEvent =
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "model.text_delta";
    delta: string;
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "orchestration.log";
    level?: "info" | "warn" | "error";
    message: string;
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "orchestration.phase";
    phase: string;
    detail?: string;
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "tool.lifecycle";
    toolId: string;
    name: string;
    phase: "start" | "output" | "end" | "error";
    detail?: string;
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "context.update";
    summary: string;
    source?: string;
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "plan.step";
    step: number;
    label: string;
    status: "pending" | "active" | "done" | "skipped";
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "plan.update";
    title?: string;
    explanation?: string;
    steps: string[];
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "code.diff_preview";
    summary: string;
    filepath?: string;
  })
  | (OrdinariusExecutionEventMeta & {
    v: OrdinariusExecutionEventV;
    type: "system.approval_waiting";
    reason: string;
  });

export function parseWireLineToExecutionEvent(
  rawLine: string,
): OrdinariusExecutionEvent | null {
  const t = rawLine.trim();
  if (!t) return null;
  try {
    const o = JSON.parse(t) as Record<string, unknown>;
    if (o.v === ORDINARIUS_EXECUTION_EVENT_VERSION && typeof o.type === "string") {
      return o as OrdinariusExecutionEvent;
    }
    if (o.type === "log" && typeof o.text === "string") {
      return {
        v: ORDINARIUS_EXECUTION_EVENT_VERSION,
        type: "orchestration.log",
        message: o.text,
      };
    }
    if (o.type === "answerDelta" && typeof o.delta === "string") {
      return {
        v: ORDINARIUS_EXECUTION_EVENT_VERSION,
        type: "model.text_delta",
        delta: o.delta,
      };
    }
  } catch {
    return {
      v: ORDINARIUS_EXECUTION_EVENT_VERSION,
      type: "orchestration.log",
      message: t,
    };
  }
  return null;
}

export type ToIdeFromWebviewProtocol = ToIdeFromWebviewOrCoreProtocol & {
  openUrl: [string, void];
  applyToFile: [ApplyToFilePayload, void];
  overwriteFile: [{ filepath: string; prevFileContent: string | null }, void];
  showTutorial: [undefined, void];
  showFile: [ShowFilePayload, void];
  toggleDevTools: [undefined, void];
  reloadWindow: [undefined, void];
  focusEditor: [undefined, void];
  toggleFullScreen: [{ newWindow?: boolean } | undefined, void];
  insertAtCursor: [{ text: string }, void];
  copyText: [{ text: string }, void];
  "jetbrains/isOSREnabled": [undefined, boolean];
  "jetbrains/onLoad": [
    undefined,
    {
      windowId: string;
      serverUrl: string;
      workspacePaths: string[];
      vscMachineId: string;
      vscMediaUrl: string;
    },
  ];
  "jetbrains/getColors": [undefined, Record<string, string | null | undefined>];
  "vscode/openMoveRightMarkdown": [undefined, void];
  acceptDiff: [AcceptOrRejectDiffPayload, void];
  rejectDiff: [AcceptOrRejectDiffPayload, void];
  "edit/sendPrompt": [
    {
      prompt: MessageContent;
      range: RangeInFileWithContents;
    },
    string | undefined,
  ];
  "edit/addCurrentSelection": [undefined, void];
  "edit/clearDecorations": [undefined, void];
  "session/share": [{ sessionId: string }, void];
  createBackgroundAgent: [
    {
      content: MessageContent;
      contextItems: ContextItemWithId[];
      selectedCode: RangeInFile[];
      organizationId?: string;
      agent?: string;
    },
    void,
  ];
  listBackgroundAgents: [
    { organizationId?: string; limit?: number },
    {
      agents: Array<{
        id: string;
        name: string | null;
        status: string;
        repoUrl: string;
        createdAt: string;
        metadata?: {
          github_repo?: string;
        };
      }>;
      totalCount: number;
    },
  ];
  openAgentLocally: [
    {
      agentSessionId: string;
    },
    void,
  ];
  setChatPermissionLevel: [{ level: string }, void];
  // Ordinarius Expert Execution (Milestone 5)
  runExpert: [RunExpertBridgePayload, RunExpertBridgeResult | undefined];
  runExpertStream: [
    RunExpertBridgePayload,
    AsyncGenerator<string, RunExpertBridgeResult | undefined>,
  ];
  "openclaw/getAvailableBaseModels": [
    undefined,
    { title: string; value: string; provider?: string; priceIndicator?: string; badges?: string[] }[]
  ];
  "openclaw/getAgentBaseModel": [
    { agentId: string },
    { model: string | null }
  ];
  "openclaw/setAgentBaseModel": [
    { agentId: string; baseModelId: string },
    { success: boolean }
  ];
  "openclaw/getAgentLora": [
    { agentId: string },
    { lora: string | null }
  ];
  "openclaw/getAvailableLoras": [
    undefined,
    { title: string; value: string }[]
  ];
  "openclaw/setAgentLora": [
    { agentId: string; loraId: string },
    { success: boolean }
  ];
  "openclaw/getTools": [
    { agentId?: string } | undefined,
    any[]
  ];
  "openclaw/toggleTool": [
    { agentId?: string; toolName: string; enabled: boolean },
    { success: boolean; error?: string }
  ];
  "openclaw/listAgents": [
    undefined,
    { id: string; name: string; isDefault: boolean }[]
  ];
  // Plan Mode (Windsurf Cascade parity)
  "plan/create": [
    { title: string; content: string },
    { success: boolean; filePath: string | null }
  ];
  "plan/list": [
    undefined,
    { plans: { name: string; path: string; createdAt: number }[] }
  ];
  "plan/read": [
    { filePath: string },
    { content: string | null }
  ];
  "plan/implement": [
    { filePath: string },
    { success: boolean }
  ];
  // Conversation History (Windsurf Cascade @-mention parity)
  "history/list": [
    { limit?: number },
    { sessionId: string; title: string; lastMessage?: string; createdAt: number }[]
  ];
  "history/getSession": [
    { sessionId: string },
    { title: string; history: any[]; sessionId: string } | null
  ];
};

export type ToWebviewFromIdeProtocol = ToWebviewFromIdeOrCoreProtocol & {
  setInactive: [undefined, void];
  "ordinarius/nativeDragOver": [undefined, void];
  "ordinarius/nativeDragLeave": [undefined, void];
  "ordinarius/nativeDrop": [{ uriList: string }, void];
  "ordinarius/terminalSelection": [{ selection: string }, void];
  "ordinarius/focusInput": [undefined, void];
  newSessionWithPrompt: [{ prompt: string }, void];
  userInput: [{ input: string }, void];
  focusContinueInput: [undefined, void];
  focusContinueInputWithoutClear: [undefined, void];
  focusContinueInputWithNewSession: [undefined, void];
  highlightedCode: [HighlightedCodePayload, void];
  setCodeToEdit: [SetCodeToEditPayload, void];
  navigateTo: [{ path: string; toggle?: boolean }, void];
  addModel: [undefined, void];

  focusContinueSessionId: [{ sessionId: string | undefined }, void];
  newSession: [undefined, void];
  loadAgentSession: [{ session: any }, void];
  setTheme: [{ theme: any }, void];
  setColors: [{ [key: string]: string }, void];
  "jetbrains/editorInsetRefresh": [undefined, void];
  "jetbrains/isOSREnabled": [boolean, void];
  setupApiKey: [undefined, void];
  setupLocalConfig: [undefined, void];
  incrementFtc: [undefined, void];
  openOnboardingCard: [undefined, void];
  applyCodeFromChat: [undefined, void];
  updateApplyState: [ApplyState, void];
  exitEditMode: [undefined, void];
  focusEdit: [undefined, void];
  generateRule: [undefined, void];
  addToChat: [AddToChatPayload, void];
  ordinariusRunProgress: [
    {
      sessionCorrelationId: string;
      event: OrdinariusExecutionEvent;
    },
    void,
  ];
  /** Mark Cascade run trace complete (stops Thought clock; keeps To-dos / Explored). */
  ordinariusRunTraceFinish: [
    {
      correlationId?: string;
      ok?: boolean;
    },
    void,
  ];
  agentEvent: [
    {
      stream: string;
      event: any;
    },
    void,
  ];
};

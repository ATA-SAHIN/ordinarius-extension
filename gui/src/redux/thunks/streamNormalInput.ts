import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import { LLMFullCompletionOptions, ModelDescription } from "core";

import { getRuleId } from "core/llm/rules/getSystemMessageWithRules";
import { ToCoreProtocol } from "core/protocol";
import { BUILT_IN_GROUP_NAME } from "core/tools/builtIn";
import { selectActiveTools } from "../selectors/selectActiveTools";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  addPromptCompletionPair,
  errorToolCall,
  ordinariusRunTraceBegin,
  ordinariusRunTraceFinish,
  setActive,
  setAppliedRulesAtIndex,
  setContextPercentage,
  setInactive,
  setInlineErrorMessage,
  setIsPruned,
  setToolGenerated,
  streamUpdate,
} from "../slices/sessionSlice";
import { ThunkApiType } from "../store";
import { buildOrdinariusStreamEnvelope } from "../../ordinarius/buildOrdinariusStreamEnvelope";
import { constructMessages } from "../util/constructMessages";

import { modelSupportsNativeTools } from "core/llm/toolSupport";
import { addSystemMessageToolsToSystemMessage } from "core/tools/systemMessageTools/buildToolsSystemMessage";
import { interceptSystemToolCalls } from "core/tools/systemMessageTools/interceptSystemToolCalls";
import { SystemMessageToolCodeblocksFramework } from "core/tools/systemMessageTools/toolCodeblocks";
import posthog from "posthog-js";
import {
  selectCurrentToolCalls,
  selectPendingToolCalls,
} from "../selectors/selectToolCalls";
import { getBaseSystemMessage } from "../util/getBaseSystemMessage";
import { callToolById } from "./callToolById";
import { evaluateToolPolicies } from "./evaluateToolPolicies";
import { preprocessToolCalls } from "./preprocessToolCallArgs";
import { streamResponseAfterToolCall } from "./streamResponseAfterToolCall";
import { savePlanToFile } from "./savePlanToFile";

/**
 * Builds completion options with reasoning configuration based on session state and model capabilities.
 *
 * @param baseOptions - Base completion options to extend
 * @param hasReasoningEnabled - Whether reasoning is enabled in the session
 * @param model - The selected model with provider and completion options
 * @returns Completion options with reasoning configuration
 */
function buildReasoningCompletionOptions(
  baseOptions: LLMFullCompletionOptions,
  hasReasoningEnabled: boolean | undefined,
  model: ModelDescription,
): LLMFullCompletionOptions {
  if (hasReasoningEnabled === undefined) {
    return baseOptions;
  }

  const reasoningOptions: LLMFullCompletionOptions = {
    ...baseOptions,
    reasoning: !!hasReasoningEnabled,
  };

  // Add reasoning budget tokens if reasoning is enabled and provider supports it
  if (hasReasoningEnabled && model.underlyingProviderName !== "ollama") {
    // Ollama doesn't support limiting reasoning tokens at this point
    reasoningOptions.reasoningBudgetTokens =
      model.completionOptions?.reasoningBudgetTokens ?? 2048;
  }

  return reasoningOptions;
}



export const streamNormalInput = createAsyncThunk<
  void,
  {
    legacySlashCommandData?: ToCoreProtocol["llm/streamChat"][0]["legacySlashCommandData"];
    depth?: number;
  },
  ThunkApiType
>(
  "chat/streamNormalInput",
  async (
    { legacySlashCommandData, depth = 0 },
    { dispatch, extra, getState },
  ) => {
    if (process.env.NODE_ENV === "test" && depth > 50) {
      const message = `Max stream depth of ${50} reached in test`;
      console.error(message, JSON.stringify(getState(), null, 2));
      throw new Error(message);
    }
    const state = getState();

    const selectedChatModel = selectSelectedChatModel(state);

    if (!selectedChatModel) {
      throw new Error("No chat model selected");
    }

    // Get tools and filter them based on the selected model
    const activeTools = selectActiveTools(state);

    // Detect OpenClaw Cascade mode: when the model routes through OpenClaw's
    // server-side ReAct loop, we must NOT inject frontend tool definitions.
    // OpenClaw handles tool execution autonomously on the backend.
    const isLocalGateway = selectedChatModel.apiBase?.includes('11434') || selectedChatModel.apiBase?.includes('2352');
    const isOpenClawCascade = isLocalGateway
      || selectedChatModel.title?.toLowerCase().includes('openclaw')
      || selectedChatModel.title?.toLowerCase().includes('coder')
      || selectedChatModel.title?.toLowerCase().includes('librarian')
      || selectedChatModel.title?.toLowerCase().includes('ra')
      || selectedChatModel.title?.toLowerCase().includes('dev')
      || selectedChatModel.provider?.toLowerCase().includes('openclaw');

    console.log(`[DIAG streamNormalInput] Cascade detection: title="${selectedChatModel.title}" provider="${selectedChatModel.provider}" isOpenClawCascade=${isOpenClawCascade}`);

    // Use the centralized selector to determine if system message tools should be used
    const useNativeTools = isOpenClawCascade
      ? false  // OpenClaw handles tools server-side
      : (state.config.config.experimental
        ?.onlyUseSystemMessageTools
        ? false
        : modelSupportsNativeTools(selectedChatModel));
    const systemToolsFramework = (!useNativeTools && !isOpenClawCascade)
      ? new SystemMessageToolCodeblocksFramework()
      : undefined;
    console.log(`[DIAG streamNormalInput] useNativeTools=${useNativeTools} systemToolsFramework=${!!systemToolsFramework}`);

    // Construct completion options
    let completionOptions: LLMFullCompletionOptions = {};
    if (useNativeTools && activeTools.length > 0 && !isOpenClawCascade) {
      completionOptions = {
        tools: activeTools,
      };
    }

    completionOptions = buildReasoningCompletionOptions(
      completionOptions,
      state.session.hasReasoningEnabled,
      selectedChatModel,
    );

    // Construct messages (excluding system message)
    const baseSystemMessage = getBaseSystemMessage(
      state.session.mode,
      selectedChatModel,
      activeTools,
    );

    const systemMessage = (systemToolsFramework && !isOpenClawCascade)
      ? addSystemMessageToolsToSystemMessage(
        systemToolsFramework,
        baseSystemMessage,
        activeTools,
      )
      : baseSystemMessage;

    // Only inject IDE surface context for non-OpenClaw models.
    // OpenClaw's Coder agent has its own strict system prompt on the backend.
    const ideContextMessage = isOpenClawCascade
      ? ''
      : `CRITICAL: You are connected to an IDE surface context (Ordinarius VS Code). NEVER output raw file text in markdown blocks in the chat.
1. For file operations (read, write, edit, apply_patch): you MUST use the \`ide_file_editor\` tool. \`ide_file_editor\` streams diffs directly to the user's active editor natively.
2. For terminal commands: you MUST use \`ide_terminal_execute\` instead of \`exec\`. This allows native IDE terminal streaming visibility.
3. For workspace context, you MUST use the native context providers (\`ide_get_problems\`, \`ide_get_diff\`, \`ide_get_open_files\`, \`ide_get_terminal_contents\`) to autonomously inspect the workspace state instead of asking the human.`;

    const finalSystemMessage = isOpenClawCascade
      ? systemMessage  // Pure system message, no IDE tool injection
      : systemMessage + "\n\n" + ideContextMessage;

    const withoutMessageIds = state.session.history.map((item) => {
      const { id: _id, ...messageWithoutId } = item.message;
      return { ...item, message: messageWithoutId };
    });

    const { messages, appliedRules, appliedRuleIndex } = constructMessages(
      withoutMessageIds,
      finalSystemMessage,
      state.config.config.rules,
      state.ui.ruleSettings,
      systemToolsFramework,
    );

    // TODO parallel tool calls will cause issues with this
    // because there will be multiple tool messages, so which one should have applied rules?
    dispatch(
      setAppliedRulesAtIndex({
        index: appliedRuleIndex,
        appliedRules: appliedRules,
      }),
    );

    dispatch(setActive());
    dispatch(setInlineErrorMessage(undefined));

    const precompiledRes = await extra.ideMessenger.request("llm/compileChat", {
      messages,
      options: completionOptions,
    });

    if (precompiledRes.status === "error") {
      if (precompiledRes.error.includes("Not enough context")) {
        dispatch(setInlineErrorMessage("out-of-context"));
        dispatch(setInactive());
        return;
      } else {
        throw new Error(precompiledRes.error);
      }
    }

    const { compiledChatMessages, didPrune, contextPercentage } =
      precompiledRes.content;

    dispatch(setIsPruned(didPrune));
    dispatch(setContextPercentage(contextPercentage));

    // Build envelope and override expert with selectedChatModel.title for OpenClaw agent sync
    const baseEnvelope = buildOrdinariusStreamEnvelope(state.session);
    const streamCompletionOptions = {
      ...completionOptions,
      ordinariusEnvelope: {
        ...baseEnvelope,
        expert: selectedChatModel.title || baseEnvelope.expert,
      },
    };

    const start = Date.now();
    const streamAborter = state.session.streamAborter;

    // Cascade UX: Initialize the native trace UI panel for this run
    // Must trigger for ALL modes (plan, agent, chat) since backend tools execute in all modes
    if (depth === 0) {
      dispatch(ordinariusRunTraceBegin({ correlationId: state.session.id || "session-unknown" }));
    }

    // Ensures the run-trace panel never gets stuck in the "running" state.
    // The OpenClaw Cascade path can finalize the stream externally (isStreaming
    // flips to false) before the post-stream tool-handling code runs, causing
    // the early returns below to skip the normal finish dispatch. Calling this
    // before any such early return guarantees the trace resolves.
    const finishTraceIfTop = (ok: boolean) => {
      if (depth === 0) {
        dispatch(
          ordinariusRunTraceFinish({
            correlationId: state.session.id || "session-unknown",
            ok,
          }),
        );
      }
    };

    try {
      let gen = extra.ideMessenger.llmStreamChat(
        {
          completionOptions: streamCompletionOptions,
          title: selectedChatModel.title,
          messages: compiledChatMessages,
          legacySlashCommandData,
          messageOptions: { precompiled: true },
        },
        streamAborter.signal,
      );
      if (systemToolsFramework && activeTools.length > 0) {
        gen = interceptSystemToolCalls(
          gen,
          streamAborter,
          systemToolsFramework,
        );
      }

      let next = await gen.next();
      while (!next.done) {
        // Soft-heal / host finish call setInactive() to clear "Generating".
        // That must NOT gateway-abort: abortStream() → post("abort") → chat.abort
        // kills R1 mid-tool (empty reply / truncated run). User Stop uses
        // cancelStream → abortStream explicitly.
        if (!getState().session.isStreaming) {
          break;
        }

        dispatch(streamUpdate(next.value));
        next = await gen.next();
      }

      // Attach prompt log and end thinking for reasoning models
      if (next.done && next.value) {
        dispatch(addPromptCompletionPair([next.value]));

        try {
          extra.ideMessenger.post("devdata/log", {
            name: "chatInteraction",
            data: {
              prompt: next.value.prompt,
              completion: next.value.completion,
              modelProvider: selectedChatModel.underlyingProviderName,
              modelName: selectedChatModel.title,
              modelTitle: selectedChatModel.title,
              sessionId: state.session.id,
              ...(!!activeTools.length && {
                tools: activeTools.map((tool) => tool.function.name),
              }),
              ...(appliedRules.length > 0 && {
                rules: appliedRules.map((rule) => ({
                  id: getRuleId(rule),
                  slug: rule.slug,
                })),
              }),
            },
          });
        } catch (e) {
          console.error("Failed to send dev data interaction log", e);
        }
      }
    } catch (e) {
      const toolCallsToCancel = selectCurrentToolCalls(getState());
      posthog.capture("stream_premature_close_error", {
        duration: (Date.now() - start) / 1000,
        model: selectedChatModel.model,
        provider: selectedChatModel.underlyingProviderName,
        context: legacySlashCommandData ? "slash_command" : "regular_chat",
        ...(legacySlashCommandData && {
          command: legacySlashCommandData.command.name,
        }),
      });
      if (
        toolCallsToCancel.length > 0 &&
        e instanceof Error &&
        e.message.toLowerCase().includes("premature close")
      ) {
        for (const tc of toolCallsToCancel) {
          dispatch(
            errorToolCall({
              toolCallId: tc.toolCallId,
              output: [
                {
                  name: "Tool Call Error",
                  description: "Premature Close",
                  content: `"Premature Close" error: this tool call was aborted mid-stream because the arguments took too long to stream or there were network issues. Please re-attempt by breaking the operation into smaller chunks or trying something else`,
                  icon: "problems",
                },
              ],
            }),
          );
        }
      } else {
        if (state.session.mode === "agent" || state.ui.isAutopilotEnabled) {
          dispatch(ordinariusRunTraceFinish({ correlationId: state.session.id || "session-unknown", ok: false }));
        }
        throw e;
      }
    } finally {
      // ONLY finish the trace here if we are not going to process tools or loop further
      // (Actually, we should remove the 'finally' trace finish and handle it at the very end of the thunk)
    }

    // Tool call sequence:
    // 1. Mark generating tool calls as generated
    const state1 = getState();
    if (streamAborter.signal.aborted || !state1.session.isStreaming) {
      finishTraceIfTop(!streamAborter.signal.aborted);
      return;
    }
    const originalToolCalls = selectCurrentToolCalls(state1);
    const generatingCalls = originalToolCalls.filter(
      (tc) => tc.status === "generating",
    );
    for (const { toolCallId } of generatingCalls) {
      dispatch(
        setToolGenerated({
          toolCallId,
          tools: state1.config.config.tools,
        }),
      );
    }

    // 2. Pre-process args to catch invalid args before checking policies
    const state2 = getState();
    if (streamAborter.signal.aborted || !state2.session.isStreaming) {
      finishTraceIfTop(!streamAborter.signal.aborted);
      return;
    }
    const generatedCalls2 = selectPendingToolCalls(state2);
    await preprocessToolCalls(dispatch, extra.ideMessenger, generatedCalls2);

    // 3. Security check: evaluate updated policies based on args
    const state3 = getState();
    if (streamAborter.signal.aborted || !state3.session.isStreaming) {
      finishTraceIfTop(!streamAborter.signal.aborted);
      return;
    }
    const generatedCalls3 = selectPendingToolCalls(state3);
    const toolPolicies = state3.ui.toolSettings;
    const policies = await evaluateToolPolicies(
      dispatch,
      extra.ideMessenger,
      activeTools,
      generatedCalls3,
      toolPolicies,
    );
    const autoApprovedPolicies = policies.filter(
      ({ policy }) => policy === "allowedWithoutPermission",
    );
    const needsApprovalPolicies = policies.filter(
      ({ policy }) => policy === "allowedWithPermission",
    );

    // 4. Execute remaining tool calls
    if (originalToolCalls.length === 0) {
      const isAutopilotEnabled = state3.ui.isAutopilotEnabled;
      const historyLength = state3.session.history.length;
      const lastMessage = historyLength > 0 ? state3.session.history[historyLength - 1] : null;
      const assistantResponseRaw = lastMessage?.message?.content || "";
      const assistantResponse = typeof assistantResponseRaw === "string" 
        ? assistantResponseRaw 
        : assistantResponseRaw.map((p: any) => p.type === "text" ? p.text : "").join("");
      
      const isTaskComplete = assistantResponse.includes("TASK_COMPLETE") || assistantResponse.includes("[TASK_COMPLETE]");
      
      if (isAutopilotEnabled && !isTaskComplete && depth < 15) {
        // In agent mode with OpenClaw backend, tools are handled by IDE natively.
        // GUI never sees tool calls, so we must NOT auto-loop.
        const isNativeOpenClawAgent = state3.session.mode === "agent";
        if (isNativeOpenClawAgent) {
          console.log(`[streamNormalInput] Native OpenClaw agent mode — stopping auto-loop at depth=${depth}`);
          dispatch(setInactive());
          dispatch(ordinariusRunTraceFinish({ correlationId: state3.session.id || "session-unknown", ok: true }));
          return;
        }
        // Automatically continue
        dispatch(
          streamUpdate([
            {
              role: "user",
              content: "Autopilot: Please continue with the next step of the task. If the task is completely finished or you require user input, please state 'TASK_COMPLETE'.",
            },
          ])
        );
        unwrapResult(await dispatch(streamNormalInput({ depth: depth + 1 })));
      } else {
        // Save plan to file if in plan mode
        if (state3.session.mode === "plan") {
          await dispatch(savePlanToFile());
        }
        dispatch(setInactive());
        if (state3.session.mode === "agent" || isAutopilotEnabled) {
          dispatch(ordinariusRunTraceFinish({ correlationId: state3.session.id || "session-unknown", ok: true }));
        }
      }
    } else if (needsApprovalPolicies.length > 0) {
      const builtInReadonlyAutoApproved = autoApprovedPolicies.filter(
        ({ toolCallState }) =>
          toolCallState.tool?.group === BUILT_IN_GROUP_NAME &&
          toolCallState.tool?.readonly,
      );

      if (builtInReadonlyAutoApproved.length > 0) {
        const state4 = getState();
        if (streamAborter.signal.aborted || !state4.session.isStreaming) {
          return;
        }
        await Promise.all(
          builtInReadonlyAutoApproved.map(async ({ toolCallState }) => {
            unwrapResult(
              await dispatch(
                callToolById({
                  toolCallId: toolCallState.toolCallId,
                  isAutoApproved: true,
                  depth: depth + 1,
                }),
              ),
            );
          }),
        );
      }

      // Save plan to file if in plan mode
      const stateForPlan = getState();
      if (stateForPlan.session.mode === "plan") {
        await dispatch(savePlanToFile());
      }
      dispatch(setInactive());
    } else {
      // auto stream cases increase thunk depth by 1 for debugging
      const state4 = getState();
      const generatedCalls4 = selectPendingToolCalls(state4);
      if (streamAborter.signal.aborted || !state4.session.isStreaming) {
        return;
      }
      if (generatedCalls4.length > 0) {
        await Promise.all(
          generatedCalls4.map(async ({ toolCallId }) => {
            unwrapResult(
              await dispatch(
                callToolById({
                  toolCallId,
                  isAutoApproved: true,
                  depth: depth + 1,
                }),
              ),
            );
          }),
        );
      } else {
        for (const { toolCallId } of originalToolCalls) {
          unwrapResult(
            await dispatch(
              streamResponseAfterToolCall({
                toolCallId,
                depth: depth + 1,
              }),
            ),
          );
        }
      }
    }
  },
);

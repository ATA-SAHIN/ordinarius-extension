import { ToolCallState } from "core";
import { useAppSelector } from "../../../redux/hooks";
import { RootState } from "../../../redux/store";
import { shouldHideFromFlatToolList } from "../../../util/toolKind";
import FunctionSpecificToolCallDiv from "./FunctionSpecificToolCallDiv";
import { McpAppRenderer } from "./MCPAppRenderer";
import { NarrationBlock } from "./NarrationBlock";
import { ToolCallDisplay } from "./ToolCallDisplay";
import { computeSafeClosingNarration } from "./narrationTimeline";
import { getStatusIcon } from "./utils";

interface ToolCallDivProps {
  toolCallStates: ToolCallState[];
  historyIndex: number;
  /** Full assistant message content (for closing narration after last mark). */
  assistantContent?: string;
  /**
   * When true (default), explore + plan tools are omitted — they render in
   * CursorAgentStack (Exploring / To-dos) instead.
   */
  hideExploreTools?: boolean;
  /** When false, skip closing NarrationBlock (only last turn assistant shows it). */
  showClosingNarration?: boolean;
}

export function ToolCallDiv({
  toolCallStates,
  historyIndex,
  assistantContent = "",
  hideExploreTools = true,
  showClosingNarration = true,
}: ToolCallDivProps) {
  const availableTools = useAppSelector(
    (state: RootState) => state.config.config.tools,
  );

  const visible = hideExploreTools
    ? toolCallStates.filter((s) => {
        const name = s.toolCall?.function?.name || "";
        return !shouldHideFromFlatToolList({
          toolName: name,
          name,
          parsedArgs: s.parsedArgs,
        });
      })
    : toolCallStates;

  const closing = showClosingNarration
    ? computeSafeClosingNarration(assistantContent, toolCallStates)
    : "";

  if (!visible.length) {
    return closing ? (
      <NarrationBlock text={closing} testId="tool-narration-closing" />
    ) : null;
  }

  const renderToolCall = (toolCallState: ToolCallState) => {
    const tool = availableTools.find(
      (t) => toolCallState.toolCall.function?.name === t.function.name,
    );

    if (toolCallState.mcpUiState) {
      return (
        <ToolCallDisplay
          icon={getStatusIcon(toolCallState.status)}
          tool={tool}
          toolCallState={toolCallState}
          historyIndex={historyIndex}
        >
          <McpAppRenderer toolCallState={toolCallState} />
        </ToolCallDisplay>
      );
    }

    return (
      <div className="flex flex-col px-1">
        <FunctionSpecificToolCallDiv
          toolCallState={toolCallState}
          historyIndex={historyIndex}
        />
      </div>
    );
  };

  return (
    <>
      {visible.map((toolCallState) => (
        <div key={toolCallState.toolCallId} className="py-0.5">
          {renderToolCall(toolCallState)}
        </div>
      ))}
      {closing ? (
        <NarrationBlock text={closing} testId="tool-narration-closing" />
      ) : null}
    </>
  );
}

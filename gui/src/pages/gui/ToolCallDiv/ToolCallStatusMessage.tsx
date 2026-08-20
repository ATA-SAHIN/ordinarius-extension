import { Tool, ToolCallState } from "core";
import Mustache from "mustache";
import { getStatusIntro } from "./utils";
import { getToolStatusLabel } from "../../../utils/toolStatusLabels";

interface ToolCallStatusMessageProps {
  tool: Tool | undefined;
  toolCallState: ToolCallState;
}

export function ToolCallStatusMessage({
  tool,
  toolCallState,
}: ToolCallStatusMessageProps) {
  const fnName =
    tool?.function.name || toolCallState.toolCall?.function?.name || "";
  const statusInfo = getToolStatusLabel(
    fnName,
    toolCallState.parsedArgs,
    toolCallState.status,
  );

  // Gateway/backend tools (not in Continue registry): still flip to past tense on done.
  if (!tool) {
    return (
      <div
        className="text-description line-clamp-4 min-w-0 break-words font-medium"
        data-testid="tool-call-title"
      >
        {statusInfo.icon} {statusInfo.label}
      </div>
    );
  }

  let intro = getStatusIntro(toolCallState.status, tool.isInstant);
  let message = "";

  // Done / instant: prefer past-tense status label (not "Reading file...").
  if (
    toolCallState.status === "done" ||
    (tool.isInstant && toolCallState.status === "calling")
  ) {
    if (tool.hasAlready) {
      message = Mustache.render(tool.hasAlready, toolCallState.parsedArgs);
    } else {
      message = `${statusInfo.icon} ${statusInfo.label}`;
    }
  } else {
    message = `${statusInfo.icon} ${statusInfo.label}`;
  }

  return (
    <div
      className="text-description line-clamp-4 min-w-0 break-words font-medium"
      data-testid="tool-call-title"
    >
      {toolCallState.status === "done"
        ? `${intro ? intro + " " : ""}${message}`
        : message}
    </div>
  );
}


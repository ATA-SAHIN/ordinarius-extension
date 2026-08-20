import { ContextItem, ToolCallState } from "core";
import { useAppSelector } from "../../../redux/hooks";
import { selectApplyStateByToolCallId } from "../../../redux/selectors/selectToolCalls";
import { FileDiffCard } from "./FileDiffCard";

type EditToolCallProps = {
  showToolCallStatusIcon?: boolean;
  relativeFilePath: string;
  changes: string;
  historyIndex: number;
  toolCallId?: string;
  output?: undefined | ContextItem[];
  status?: ToolCallState["status"];
  originalContent?: string;
};

export function EditFile(props: EditToolCallProps) {
  if (!props.relativeFilePath) {
    return null;
  }

  const applyState = useAppSelector((state) =>
    props.toolCallId
      ? selectApplyStateByToolCallId(state, props.toolCallId)
      : undefined,
  );

  const oldContent =
    props.originalContent ?? applyState?.originalFileContent ?? "";
  // `changes` is typically the proposed new file body (or a patch hunk).
  // Prefer apply-state fileContent when present (post-write verify).
  const newContent =
    applyState?.fileContent ?? props.changes ?? "";

  if (!newContent && !oldContent) {
    return null;
  }

  return (
    <FileDiffCard
      filepath={props.relativeFilePath}
      oldContent={oldContent}
      newContent={newContent || props.changes || ""}
      toolCallId={props.toolCallId}
      status={props.status}
      historyIndex={props.historyIndex}
    />
  );
}

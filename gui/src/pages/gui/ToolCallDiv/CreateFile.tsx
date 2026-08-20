import { FileDiffCard } from "./FileDiffCard";

interface CreateFileToolCallProps {
  relativeFilepath: string;
  fileContents: string;
  historyIndex: number;
  toolCallId?: string;
  status?: string;
  /** Prior disk content when overwriting; omit/empty for new files. */
  originalContent?: string;
}

export function CreateFile(props: CreateFileToolCallProps) {
  if (!props.relativeFilepath) {
    return null;
  }
  if (props.fileContents === undefined || props.fileContents === null) {
    return null;
  }

  return (
    <FileDiffCard
      filepath={props.relativeFilepath}
      oldContent={props.originalContent ?? ""}
      newContent={props.fileContents}
      toolCallId={props.toolCallId}
      status={props.status}
      historyIndex={props.historyIndex}
    />
  );
}

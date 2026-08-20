import { ToolCallState } from "core";
import { BuiltInToolNames } from "core/tools/builtIn";
import { EditOperation } from "core/tools/definitions/multiEdit";
import { CreateFile } from "./CreateFile";
import { EditFile } from "./EditFile";
import { FindAndReplaceDisplay } from "./FindAndReplace";
import { RunTerminalCommand } from "./RunTerminalCommand";

/**
 * Status affordance for compact lines — no green ✓ column (Cursor-style).
 * In-progress: spinner. Error: ✕. Done: nothing (label past-tense is enough).
 */
function StatusIcon({ status }: { status: string }) {
  if (status === "done") {
    return null;
  }
  if (status === "errored" || status === "canceled") {
    return (
      <span className="text-red-500 mr-1.5" data-testid="compact-status-error">
        ✕
      </span>
    );
  }
  return (
    <span
      className="text-blue-400 mr-1.5 inline-block animate-spin text-[10px]"
      data-testid="compact-status-busy"
    >
      ⏳
    </span>
  );
}

/**
 * Compact one-liner: `Read filename.ts` or `⏳ Searching...`
 * (no per-line green checkmark spam)
 */
function CompactStepLine({
  icon,
  label,
  detail,
  status,
}: {
  icon: string;
  label: string;
  detail?: string;
  status: string;
}) {
  return (
    <div
      className="text-description flex items-center gap-1 px-4 py-0.5 text-xs"
      data-testid="compact-step-line"
      data-status={status}
    >
      <StatusIcon status={status} />
      {icon ? <span className="opacity-60">{icon}</span> : null}
      <span>{label}</span>
      {detail && <span className="opacity-50">{detail}</span>}
    </div>
  );
}

function FunctionSpecificToolCallDiv({
  toolCallState,
  historyIndex,
}: {
  toolCallState: ToolCallState;
  historyIndex: number;
}) {
  const args = toolCallState.parsedArgs;
  const processedArgs = toolCallState.processedArgs;
  const toolCall = toolCallState.toolCall;
  const status = toolCallState.status || "calling";

  const toolName = toolCall.function?.name;

  switch (toolName) {
    // ═══ READ ═══
    case BuiltInToolNames.ReadFile:
    case BuiltInToolNames.ReadFileRange:
    case BuiltInToolNames.ReadCurrentlyOpenFile:
    case "read_file":
    case "read_file_range":
    case "ide_file_editor": { // OpenClaw read/write bridge
      const action = String(args?.action || args?.op || "").toLowerCase();
      const isWrite =
        /write|request_write|create|edit|save|apply/.test(action) ||
        args?.contents !== undefined ||
        args?.content !== undefined ||
        args?.proposedText !== undefined;
      if (isWrite) {
        return (
          <CreateFile
            relativeFilepath={args?.filepath ?? args?.path ?? ""}
            fileContents={
              args?.contents ?? args?.content ?? args?.proposedText ?? ""
            }
            originalContent={
              args?.originalContent ??
              args?.originalFileContent ??
              processedArgs?.editingFileContents
            }
            toolCallId={toolCall.id}
            status={status}
            historyIndex={historyIndex}
          />
        );
      }
      const readPath = args?.filepath || args?.path || "";
      const readBasename = readPath.split("/").pop() || readPath || "file";
      // Cursor: `Read File.tsx L1-40` (not `#L…`)
      const start = args?.startLine ?? args?.start_line;
      const end = args?.endLine ?? args?.end_line;
      const lineRange =
        start != null && end != null
          ? `L${start}-${end}`
          : start != null
            ? `L${start}`
            : "";
      const rangeSuffix = lineRange ? ` ${lineRange}` : "";
      const label =
        status === "done"
          ? `Read ${readBasename}${rangeSuffix}`
          : `Reading ${readBasename}${rangeSuffix}...`;
      return <CompactStepLine icon="" label={label} status={status} />;
    }

    // ═══ CREATE FILE / FULL WRITE ═══
    case BuiltInToolNames.CreateNewFile:
    case "write_file":
      return (
        <CreateFile
          relativeFilepath={args?.filepath ?? args?.path ?? ""}
          fileContents={
            args?.contents ??
            args?.content ??
            processedArgs?.newFileContents ??
            ""
          }
          originalContent={
            args?.originalContent ??
            args?.originalFileContent ??
            processedArgs?.editingFileContents
          }
          toolCallId={toolCall.id}
          status={status}
          historyIndex={historyIndex}
        />
      );

    // ═══ EDIT FILE ═══
    case BuiltInToolNames.EditExistingFile:
      return (
        <EditFile
          relativeFilePath={processedArgs?.filepath ?? args?.filepath ?? ""}
          changes={
            processedArgs?.newFileContents ??
            processedArgs?.changes ??
            args?.changes ??
            ""
          }
          originalContent={
            processedArgs?.editingFileContents ??
            args?.originalContent ??
            args?.originalFileContent
          }
          toolCallId={toolCall.id}
          status={status}
          historyIndex={historyIndex}
        />
      );

    // ═══ SINGLE FIND AND REPLACE (DIFF) ═══
    case BuiltInToolNames.SingleFindAndReplace: {
      const edits: EditOperation[] = [
        {
          old_string: processedArgs?.old_string ?? args?.old_string ?? "",
          new_string: processedArgs?.new_string ?? args?.new_string ?? "",
          replace_all: processedArgs?.replace_all ?? args?.replace_all,
        },
      ];
      return (
        <FindAndReplaceDisplay
          editingFileContents={processedArgs?.editingFileContents}
          fileUri={processedArgs?.fileUri ?? ""}
          newFileContents={processedArgs?.newFileContents}
          relativeFilePath={processedArgs?.filepath ?? args?.filepath ?? ""}
          edits={edits}
          toolCallId={toolCall.id}
          historyIndex={historyIndex}
        />
      );
    }

    // ═══ MULTI EDIT ═══
    case BuiltInToolNames.MultiEdit:
      return (
        <FindAndReplaceDisplay
          editingFileContents={processedArgs?.editingFileContents}
          relativeFilePath={processedArgs?.filepath ?? args?.filepath ?? ""}
          fileUri={processedArgs?.fileUri ?? ""}
          newFileContents={processedArgs?.newFileContents}
          edits={processedArgs?.edits ?? args?.edits ?? []}
          toolCallId={toolCall.id}
          historyIndex={historyIndex}
        />
      );

    // ═══ TERMINAL ═══
    case BuiltInToolNames.RunTerminalCommand:
    case "run_terminal_command":
    case "ide_terminal_execute":
    case "runInTerminal":
      return (
        <RunTerminalCommand
          command={args?.command ?? args?.cmd ?? ""}
          toolCallState={toolCallState}
          toolCallId={toolCall.id}
        />
      );

    // ═══ SEARCH ═══
    case BuiltInToolNames.GrepSearch:
    case "grep_search":
    case "grepInFiles":
    case "grep_in_files": {
      const query = args?.query || args?.pattern || "";
      const dir = args?.directory || args?.filepath || ".";
      const dirBasename = dir.split("/").pop() || dir;
      
      let resultCountStr = "";
      if (status === "done" && toolCallState.output && toolCallState.output.length > 0) {
        // Try to guess the number of files/results from the output
        const outStr = toolCallState.output[0]?.content || "";
        const lines = outStr.split("\\n").filter(l => l.trim().length > 0);
        // This is a rough heuristic. If it returns standard grep format, each line is a match
        const count = lines.length;
        if (count > 0 && count < 100) {
          resultCountStr = ` (${count})`;
        } else if (count >= 100) {
          resultCountStr = ` (100+)`;
        } else {
          resultCountStr = ` (0)`;
        }
      }

      const label =
        status === "done"
          ? `Searched ${query} in ${dirBasename}${resultCountStr}`
          : `Searching ${query}...`;
      return <CompactStepLine icon="🔍" label={label} status={status} />;
    }

    case BuiltInToolNames.FileGlobSearch:
    case "file_glob_search":
    case "searchFiles":
    case "search_files": {
      const pattern = args?.pattern || args?.query || "";
      let resultCountStr = "";
      if (status === "done" && toolCallState.output && toolCallState.output.length > 0) {
        const outStr = toolCallState.output[0]?.content || "";
        const lines = outStr.split("\\n").filter(l => l.trim().length > 0);
        const count = lines.length;
        if (count > 0 && count < 100) {
          resultCountStr = ` (${count})`;
        } else if (count >= 100) {
          resultCountStr = ` (100+)`;
        } else {
          resultCountStr = ` (0)`;
        }
      }
      const label =
        status === "done"
          ? `Found files for ${pattern}${resultCountStr}`
          : `Searching for ${pattern}...`;
      return <CompactStepLine icon="🔍" label={label} status={status} />;
    }

    case BuiltInToolNames.SearchWeb: {
      const webQuery = args?.query || "";
      const label =
        status === "done"
          ? `Web search ${webQuery}`
          : `Web searching...`;
      return <CompactStepLine icon="🌐" label={label} status={status} />;
    }

    // ═══ LIST ═══
    case BuiltInToolNames.LSTool: {
      const lsDir = args?.directory || args?.path || ".";
      const lsBasename = lsDir.split("/").pop() || lsDir;
      const label = status === "done" ? `Listed ${lsBasename}` : `Listing...`;
      return <CompactStepLine icon="📁" label={label} status={status} />;
    }

    // ═══ VIEW DIFF ═══
    case BuiltInToolNames.ViewDiff: {
      const diffPath = args?.filepath || "";
      const diffBasename = diffPath.split("/").pop() || diffPath;
      return (
        <CompactStepLine
          icon="📊"
          label={`View diff ${diffBasename}`}
          status={status}
        />
      );
    }

    // ═══ FETCH URL ═══
    case BuiltInToolNames.FetchUrlContent: {
      const url = args?.url || "";
      const shortUrl = url.length > 50 ? url.substring(0, 47) + "..." : url;
      return (
        <CompactStepLine
          icon="🌐"
          label={`Fetched ${shortUrl}`}
          status={status}
        />
      );
    }

    // ═══ CODEBASE ═══
    case BuiltInToolNames.CodebaseTool: {
      const cbQuery = args?.query || "";
      const label =
        status === "done"
          ? `Codebase search ${cbQuery}`
          : `Searching codebase...`;
      return <CompactStepLine icon="🔎" label={label} status={status} />;
    }

    default: {
      // Fallback: never silently drop known Cascade/OpenClaw tool names
      const name = String(toolName || "tool");
      const detail =
        args?.filepath ||
        args?.path ||
        args?.command ||
        args?.query ||
        args?.pattern ||
        "";
      const detailShort =
        typeof detail === "string"
          ? detail.split("/").pop() || detail
          : "";
      return (
        <CompactStepLine
          icon="⚙"
          label={name.replace(/_/g, " ")}
          detail={detailShort ? ` ${detailShort}` : undefined}
          status={status}
        />
      );
    }
  }
}

export default FunctionSpecificToolCallDiv;

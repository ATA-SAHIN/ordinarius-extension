import { ToolCallDelta } from "../../..";
import { createDelta } from "../systemToolUtils";
import { ToolCallParseState } from "../types";

/*
  Parse JSON tool call format: {"name": "tool_name", "arguments": {...}}
  Used by models like qwen2.5-coder that output raw JSON instead of BEGIN_ARG/END_ARG
*/
function tryParseJsonToolCall(
  buffer: string,
  state: ToolCallParseState,
): ToolCallDelta[] | undefined {
  // Check if this is a JSON tool call or JSON codeblock
  let jsonStr: string;

  if (buffer.startsWith("JSON_TOOL_CALL:")) {
    jsonStr = buffer.substring("JSON_TOOL_CALL:".length).trim();
  } else if (buffer.startsWith("JSON_CODEBLOCK:")) {
    // Extract JSON from codeblock: ```json\n{...}\n```
    const content = buffer.substring("JSON_CODEBLOCK:".length);
    // Find the JSON object within the codeblock
    const jsonMatch = content.match(/\{[\s\S]*"name"\s*:\s*"[^"]+"/);
    if (!jsonMatch) {
      return undefined; // Wait for more content
    }
    jsonStr = content.substring(content.indexOf("{"));
    // Remove closing ``` if present
    jsonStr = jsonStr.replace(/```\s*$/, "").trim();
  } else if (buffer.trim().startsWith("{")) {
    // Directly capture raw JSON payload without OpenClaw Gateway prefixes
    const content = buffer.trim();
    // Use heuristic to avoid parsing standard curly braces in human text until we see "name":
    if (!content.includes('"name"')) {
      return undefined;
    }
    jsonStr = content;
  } else {
    return undefined;
  }

  // Try to find complete JSON
  let braceCount = 0;
  let jsonEnd = -1;
  for (let i = 0; i < jsonStr.length; i++) {
    if (jsonStr[i] === "{") braceCount++;
    if (jsonStr[i] === "}") {
      braceCount--;
      if (braceCount === 0) {
        jsonEnd = i + 1;
        break;
      }
    }
  }

  if (jsonEnd === -1) {
    return undefined; // Incomplete JSON, wait for more chunks
  }

  try {
    const rawTarget = jsonStr.substring(0, jsonEnd);
    const json = JSON.parse(rawTarget);
    const toolName = json.name || json.function?.name || "";
    const args = json.arguments || json.function?.arguments || {};

    if (!toolName) {
      return undefined;
    }

    state.done = true;

    // Create deltas for the complete tool call
    const deltas: ToolCallDelta[] = [];
    deltas.push(createDelta(toolName, "", state.toolCallId));

    // Add arguments
    const argsStr = typeof args === "string" ? args : JSON.stringify(args);
    deltas.push(createDelta("", argsStr, state.toolCallId));

    return deltas;
  } catch (e) {
    if ((e as Error).name === "SyntaxError") {
      // Stream is incomplete or JSON has inner brace strings tricking the naive byte counter.
      // E.g: {"url": "http://"} (brace inside string)
      // Log the exact payload to debug, but otherwise wait for more chunks.
      console.debug(`[ToolParser] Warning: JSON chunk SyntaxError. jsonEnd=${jsonEnd}, bufferFragment=${JSON.stringify(jsonStr)}`);
    } else {
      console.warn("Failed to parse JSON tool call:", e);
    }
    return undefined;
  }
}

/*
  Efficiently applies chunks to a tool call state as they come in
  Expects chunks to be broken so that new lines and codeblocks are alone
  For now, this parser collects entire arg before
  This is because support for JSON booleans is tricky otherwise
*/
// Store JSON deltas to return one at a time
let pendingJsonDeltas: ToolCallDelta[] = [];

export function handleToolCallBuffer(
  chunk: string,
  state: ToolCallParseState,
): ToolCallDelta | undefined {
  // Return pending JSON deltas if any
  if (pendingJsonDeltas.length > 0) {
    return pendingJsonDeltas.shift();
  }

  // Add chunks
  const lineIndex = state.currentLineIndex;
  if (!state.lineChunks[lineIndex]) {
    state.lineChunks[lineIndex] = [];
  }
  state.lineChunks[lineIndex].push(chunk);

  // Check for JSON tool call format (JSON_TOOL_CALL or JSON_CODEBLOCK)
  const fullBuffer = state.lineChunks.flat().join("");
  const trimmedBuffer = fullBuffer.trim();
  if (
    trimmedBuffer.startsWith("JSON_TOOL_CALL:") ||
    trimmedBuffer.startsWith("JSON_CODEBLOCK:") ||
    (trimmedBuffer.startsWith("{") && trimmedBuffer.includes('"name"'))
  ) {
    const jsonDeltas = tryParseJsonToolCall(trimmedBuffer, state);
    if (jsonDeltas && jsonDeltas.length > 0) {
      pendingJsonDeltas = jsonDeltas.slice(1);
      return jsonDeltas[0];
    }
    return undefined; // Wait for complete JSON
  }

  const isNewLine = chunk === "\n";
  if (isNewLine) {
    state.currentLineIndex++;
  }

  const line = state.lineChunks[lineIndex].join("");

  switch (lineIndex) {
    // The first line will be skipped (e.g. ```tool\n)
    case 0:
      // non-standard start sequences will sometimes include stuff in the tool_name line
      const splitBuffer = line.split("\n");
      if (splitBuffer[0]) {
        state.lineChunks[0] = [splitBuffer[0], "\n"];
      }
      if (splitBuffer[1]) {
        state.lineChunks[1] = [splitBuffer[1]];
      }

      state.currentLineIndex = 1;
    // Tool name line - process once line 2 is reached
    case 1:
      if (isNewLine) {
        // Support both "tool_name: abc" and "name: abc"
        let name = (line.split(/(?:tool_?)?name:/i)[1] ?? "").trim();
        // If the regex failed, maybe the LLM just wrote the tool name directly or used "Tool: "
        if (!name && line.trim()) {
          const stripped = line.trim().replace(/^tool:\s*/i, "");
          if (stripped && !stripped.includes(" ")) name = stripped; // Must be a single token
        }
        if (!name) {
          throw new Error("Invalid tool name");
        }
        return createDelta(name, "", state.toolCallId);
      }
      return;
    default:
      if (state.isWithinArgStart) {
        if (isNewLine) {
          const argName = (line.split(/begin_?arg:/i)[1] ?? "").trim();
          if (!argName) {
            throw new Error("Invalid begin arg line");
          }
          state.currentArgName = argName;
          state.isWithinArgStart = false;
          const argPrefix = state.processedArgNames.size === 0 ? "{" : ",";
          return createDelta("", `${argPrefix}"${argName}":`, state.toolCallId);
        }
      } else if (state.currentArgName) {
        if (isNewLine) {
          const isEndArgTag = line.match(/end_?arg/i);
          if (isEndArgTag) {
            let trimmedValue = state.currentArgChunks.join("").trim();
            state.currentArgChunks.length = 0;
            state.processedArgNames.add(state.currentArgName);
            state.currentArgName = undefined;

            try {
              if (
                trimmedValue.startsWith("[") ||
                trimmedValue.startsWith("{")
              ) {
                trimmedValue = trimmedValue.replace(
                  /"((?:\\[\s\S]|[^"\\])*?)"/g,
                  (match) => {
                    const content = match.slice(1, -1);
                    // Replace unescaped newlines
                    return (
                      '"' +
                      content
                        .replace(/([^\\])\n/g, "$1\\n")
                        .replace(/^\n/g, "\\n") +
                      '"'
                    );
                  },
                );
              }
              const parsed = JSON.parse(trimmedValue);
              const stringifiedArg = JSON.stringify(parsed);
              return createDelta("", stringifiedArg, state.toolCallId);
            } catch (e) {
              const stringifiedArg = JSON.stringify(trimmedValue);
              return createDelta("", stringifiedArg, state.toolCallId);
            }
          } else {
            state.currentArgChunks.push(line);
          }
        }
      } else {
        // Check for entry into arg
        const isBeginArgLine = line.match(/begin_?arg:/i);
        if (isBeginArgLine) {
          state.isWithinArgStart = true;
        }

        // Check for exit
        if (line === "```" || isNewLine) {
          state.done = true;
          // finish args JSON if applicable
          if (state.processedArgNames.size > 0) {
            return createDelta("", "}", state.toolCallId);
          }
        }
      }
  }
}

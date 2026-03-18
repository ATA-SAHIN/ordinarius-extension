import { SystemMessageToolsFramework } from "./types";

export function detectToolCallStart(
  buffer: string,
  toolCallFramework: SystemMessageToolsFramework,
) {
  const starts = toolCallFramework.acceptedToolCallStarts;
  let modifiedBuffer = buffer;
  let isInToolCall = false;
  let isInPartialStart = false;
  const lowerCaseBuffer = buffer.toLowerCase();
  
  for (let i = 0; i < starts.length; i++) {
    const [start, replacement] = starts[i];
    
    // Check if buffer starts with the pattern
    if (lowerCaseBuffer.startsWith(start)) {
      // for non-standard cases like no ```tool codeblock, etc, replace before adding to buffer, case insensitive
      if (i !== 0) {
        modifiedBuffer = buffer.replace(new RegExp(start, "i"), replacement);
      }
      isInToolCall = true;
      break;
    } 
    // Check if this could be a partial match (pattern starts with buffer)
    else if (start.startsWith(lowerCaseBuffer)) {
      isInPartialStart = true;
    }
    // For JSON patterns, also check if they appear ANYWHERE in the buffer (not just at start)
    // This handles cases where model outputs "Here's the file:\n{ \"name\": ..."
    else if (start.startsWith('{"') || start.startsWith('{ "')) {
      const jsonIndex = lowerCaseBuffer.indexOf(start);
      if (jsonIndex !== -1) {
        // Extract from JSON start to end of buffer
        const jsonPart = buffer.substring(jsonIndex);
        modifiedBuffer = replacement + jsonPart.substring(start.length);
        isInToolCall = true;
        break;
      }
      // Check for partial JSON at end of buffer
      for (let len = start.length - 1; len > 0; len--) {
        if (lowerCaseBuffer.endsWith(start.substring(0, len))) {
          isInPartialStart = true;
          break;
        }
      }
    }
  }
  
  return {
    isInToolCall,
    isInPartialStart,
    modifiedBuffer,
  };
}

import { createSelector } from "@reduxjs/toolkit";
import { Tool } from "core";
import { BUILT_IN_GROUP_NAME } from "core/tools/builtIn";
import { DEFAULT_TOOL_SETTING } from "../slices/uiSlice";
import { RootState } from "../store";

export const selectActiveTools = createSelector(
  [
    (store: RootState) => store.session.mode,
    (store: RootState) => store.config.config.tools,
    (store: RootState) => store.ui.toolSettings,
    (store: RootState) => store.ui.toolGroupSettings,
  ],
  (mode, tools, policies, groupPolicies): Tool[] => {
    if (mode === "chat") {
      return [];
    } else {
      const enabledTools = tools.filter((tool) => {
        const toolPolicy =
          policies[tool.function.name] ??
          tool.defaultToolPolicy ??
          DEFAULT_TOOL_SETTING;
        return (
          toolPolicy !== "disabled" && groupPolicies[tool.group] !== "exclude"
        );
      });
      if (mode === "plan") {
        return enabledTools.filter((t) => {
          const name = t.function.name.toLowerCase();
          
          // Exception: allow terminal commands, because the terminal tool has its own security 
          // prompt (Potentially dangerous command) and the Librarian needs it for `cli.py analyze`.
          if (name.includes("terminal") || name.includes("cmd") || name.includes("shell") || name.includes("execute")) {
            return true;
          }

          if (t.group === BUILT_IN_GROUP_NAME) {
            return t.readonly;
          }
          
          // Strict filtering for external/MCP tools in Plan Mode (like Librarian)
          // Hide tools that are clearly for writing/mutating state

          const writeKeywords = ["ingest", "purge", "delete", "write", "update", "run", "execute", "create", "edit", "remove", "add", "insert", "modify"];
          const isWriteTool = writeKeywords.some(kw => name.includes(kw));
          
          return !isWriteTool;
        });
      }
      return enabledTools;
    }
  },
);

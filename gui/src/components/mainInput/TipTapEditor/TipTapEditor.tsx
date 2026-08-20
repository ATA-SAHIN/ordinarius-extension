import { Editor, EditorContent, JSONContent } from "@tiptap/react";
import { ContextProviderDescription, InputModifiers } from "core";
import { modelSupportsImages } from "core/llm/autodetect";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useWebviewListener } from "../../../hooks/useWebviewListener";
import useIsOSREnabled from "../../../hooks/useIsOSREnabled";
import useUpdatingRef from "../../../hooks/useUpdatingRef";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { selectSelectedChatModel } from "../../../redux/slices/configSlice";
import InputToolbar, { ToolbarOptions } from "../InputToolbar";
import { ComboBoxItem } from "../types";
import { DragOverlay } from "./components/DragOverlay";
import { InputBoxDiv } from "./components/StyledComponents";
import { useMainEditor } from "./MainEditorProvider";
import "./TipTapEditor.css";
import { createEditorConfig, getPlaceholderText } from "./utils/editorConfig";
import { handleImageFile } from "./utils/imageUtils";
import { useEditorEventHandlers } from "./utils/keyHandlers";

export interface TipTapEditorProps {
  availableContextProviders: ContextProviderDescription[];
  availableSlashCommands: ComboBoxItem[];
  isMainInput: boolean;
  onEnter: (
    editorState: JSONContent,
    modifiers: InputModifiers,
    editor: Editor,
  ) => void;
  editorState?: JSONContent;
  toolbarOptions?: ToolbarOptions;
  placeholder?: string;
  historyKey: string;

  // TODO: This isn't actually used anywhere in this component, but it appears
  // to be pulled into some of our TipTap extensions.
  inputId: string;
}

export const TIPPY_DIV_ID = "tippy-js-div";

function TipTapEditorInner(props: TipTapEditorProps) {
  const dispatch = useAppDispatch();
  const mainEditorContext = useMainEditor();

  const ideMessenger = useContext(IdeMessengerContext);
  const isOSREnabled = useIsOSREnabled();

  const defaultModel = useAppSelector(selectSelectedChatModel);
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  const historyLength = useAppSelector(
    (store) => store.session.history?.length ?? 0,
  );
  const isInEdit = useAppSelector((store) => store.session.isInEdit);

  const { editor, onEnter } = createEditorConfig({
    props,
    ideMessenger,
    dispatch,
  });

  // Register the main editor with the provider
  useEffect(() => {
    if (props.isMainInput && editor) {
      mainEditorContext.setMainEditor(editor);
      mainEditorContext.setInputId(props.inputId);
      mainEditorContext.onEnterRef.current = onEnter;
    }
  }, [
    editor,
    props.isMainInput,
    props.inputId,
    mainEditorContext,
    onEnter,
    isStreaming,
  ]);

  const [shouldHideToolbar, setShouldHideToolbar] = useState(true);

  useEffect(() => {
    if (!editor) {
      return;
    }
    const placeholder = getPlaceholderText(props.placeholder, historyLength);
    const placeholderExt = editor.extensionManager.extensions.find(
      (e) => e.name === "placeholder",
    ) as any;
    if (placeholderExt) {
      placeholderExt.options["placeholder"] = placeholder;
      editor.view.dispatch(editor.state.tr);
    }
  }, [editor, props.placeholder, historyLength]);

  useEffect(() => {
    if (props.isMainInput) {
      editor?.commands.clearContent(true);
    }
  }, [editor, props.isMainInput]);

  useEffect(() => {
    if (isInEdit) {
      setShouldHideToolbar(false);
    }
  }, [isInEdit]);

  const editorFocusedRef = useUpdatingRef(editor?.isFocused, [editor]);

  useEffect(() => {
    if (props.isMainInput) {
      /**
       * I have a strong suspicion that many of the other focus
       * commands are redundant, especially the ones inside
       * useTimeout.
       */
      editor?.commands.focus();
    }
  }, [props.isMainInput, editor]);

  // Re-focus main input after done generating
  useEffect(() => {
    if (editor && !isStreaming && props.isMainInput && document.hasFocus()) {
      editor.commands.focus(undefined, { scrollIntoView: false });
    }
  }, [props.isMainInput, isStreaming, editor]);

  // Recovery mechanism: ensure historical inputs regain editability when streaming ends
  useEffect(() => {
    if (!isStreaming && !props.isMainInput && editor) {
      // Small delay to ensure editor state has settled after streaming transition
      const timeoutId = setTimeout(() => {
        if (editor && !editor.isDestroyed) {
          // Force re-enable the editor
          editor.setOptions({ editable: true });
          // Trigger view update to refresh editor state
          editor.view.dispatch(editor.state.tr);
        }
      }, 100);

      return () => clearTimeout(timeoutId);
    }
  }, [isStreaming, props.isMainInput]);

  const [showDragOverMsg, setShowDragOverMsg] = useState(false);

  const [activeKey, setActiveKey] = useState<string | null>(null);

  const insertCharacterWithWhitespace = useCallback(
    (char: string) => {
      if (!editor) {
        return;
      }
      const text = editor.getText();
      if (!text.endsWith(char)) {
        if (text.length > 0 && !text.endsWith(" ")) {
          editor.commands.insertContent(` ${char}`);
        } else {
          editor.commands.insertContent(char);
        }
      }
    },
    [editor],
  );

  const { handleKeyUp, handleKeyDown } = useEditorEventHandlers({
    editor,
    isOSREnabled: isOSREnabled,
    editorFocusedRef,
    setActiveKey,
  });

  const blurTimeout = useRef<NodeJS.Timeout | null>(null);
  const cancelBlurTimeout = useCallback(() => {
    if (blurTimeout.current) {
      clearTimeout(blurTimeout.current);
      blurTimeout.current = null;
    }
  }, [blurTimeout]);

  const handleBlur = useCallback(
    (e: React.FocusEvent) => {
      if (isInEdit) {
        return;
      }
      // Check if the new focus target is within our InputBoxDiv
      const currentTarget = e.currentTarget;
      const relatedTarget = e.relatedTarget as Node | null;

      if (relatedTarget && currentTarget?.contains(relatedTarget)) {
        return;
      }
      // Otherwise give e.g. listboxes a chance to cancel the hiding
      blurTimeout.current = setTimeout(() => {
        setShouldHideToolbar(true);
      }, 100);
    },
    [isInEdit, blurTimeout],
  );

  const handleFocus = useCallback(() => {
    cancelBlurTimeout();
    setShouldHideToolbar(false);
  }, [cancelBlurTimeout]);

  // Native IDE IPC Drag/Drop listeners (bypasses iframe pointer-events blocks)
  useWebviewListener(
    "ordinarius/nativeDragOver",
    async () => {
      setShowDragOverMsg(true);
    },
    []
  );

  useWebviewListener(
    "ordinarius/nativeDragLeave",
    async () => {
      setShowDragOverMsg(false);
    },
    []
  );

  useWebviewListener(
    "ordinarius/nativeDrop",
    async (data: { uriList: string }) => {
      setShowDragOverMsg(false);
      if (isInEdit) return;

      const uriList = data.uriList;
      if (uriList && uriList.length > 0) {
        const lines = uriList.split(/\r?\n/).map((f) => f.trim()).filter((f) => f.length > 0 && !f.startsWith("#"));

        for (let line of lines) {
          let cleanedPath = line.replace(/^file:\/\//i, ""); // Strip file:// if present
          try { cleanedPath = decodeURIComponent(cleanedPath); } catch { }

          if (cleanedPath.startsWith("/") || /^[a-zA-Z]:\\/.test(cleanedPath)) {
            let fileName = cleanedPath.split(/[/\\]/).pop() || cleanedPath;

            if (editor) {
              editor.commands.insertContent({
                type: "mention",
                attrs: {
                  id: cleanedPath,
                  label: fileName,
                  title: fileName,
                  itemType: "file",
                  query: cleanedPath
                }
              });
              editor.commands.insertContent(" ");
            }
          }
        }
      }
    },
    [editor, isInEdit]
  );

  // Terminal Selection listener — handles "Add Terminal Selection to Chat"
  useWebviewListener(
    "ordinarius/terminalSelection",
    async (data: { selection: string }) => {
      console.log("[TipTapEditor] Received ordinarius/terminalSelection payload:", data, "isInEdit:", isInEdit, "editor:", !!editor);
      ideMessenger.post("showFile", { filepath: `ordinarius-debug-trace: TipTap Received Terminal Selection! Data exists: ${!!data?.selection}, isInEdit: ${isInEdit}, editorExists: ${!!editor}` } as any);

      if (isInEdit || !editor) {
        ideMessenger.post("showFile", { filepath: "ordinarius-debug-trace: TipTap Bailing out early!" } as any);
        return;
      }

      const selection = data?.selection;
      if (selection && selection.trim().length > 0) {
        console.log("[TipTapEditor] Inserting terminal mention node...");
        // Insert as an inline mention so it renders as a visual context pill (Windsurf style)
        editor.commands.insertContent({
          type: "mention",
          attrs: {
            id: `terminal-selection-${Date.now()}`,
            query: `terminal-selection`,
            itemType: "terminal",
            label: "Terminal Selection",
            renderInlineAs: selection.trim()
          }
        });
        editor.commands.insertContent(" ");
        editor.commands.focus();
        ideMessenger.post("showFile", { filepath: "ordinarius-debug-trace: TipTap terminal insertion SUCCESS_COMPLETED" } as any);
      } else {
        ideMessenger.post("showFile", { filepath: "ordinarius-debug-trace: TipTap Selection was EMPTY or missing!" } as any);
      }
    },
    [editor, isInEdit, ideMessenger]
  );

  // Terminal Focus Input listener — handles "Open Inline Chat" (Ctrl+I)
  useWebviewListener(
    "ordinarius/focusInput",
    async () => {
      if (editor) {
        editor.commands.focus();
      }
    },
    [editor]
  );

  // Global drop handler — only handles image drops.
  // File/URI drops are exclusively handled by the native ViewPane IPC (ordinarius/nativeDrop).
  useEffect(() => {
    const handleDrop = (event: DragEvent) => {
      if (isInEdit) return;
      if (event.shiftKey) return;
      setShowDragOverMsg(false);

      // Image drops only
      let imageFile = event.dataTransfer?.files?.[0];
      if (imageFile && imageFile.type.startsWith("image/")) {
        event.preventDefault();
        if (
          !defaultModel ||
          !modelSupportsImages(
            defaultModel.provider,
            defaultModel.model,
            defaultModel.title,
            defaultModel.capabilities,
          )
        ) {
          return;
        }
        void handleImageFile(ideMessenger, imageFile).then((result) => {
          if (!editor) {
            return;
          }
          if (result) {
            const [_, dataUrl] = result;
            const { schema } = editor.state;
            const node = schema.nodes.image.create({ src: dataUrl });
            const tr = editor.state.tr.insert(0, node);
            editor.view.dispatch(tr);
          }
        });
        return;
      }
    };

    document.addEventListener("drop", handleDrop);
    return () => {
      document.removeEventListener("drop", handleDrop);
    };
  }, [editor, defaultModel, isInEdit, ideMessenger]);

  return (
    <InputBoxDiv
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      className={
        !props.isMainInput && shouldHideToolbar
          ? "cursor-pointer"
          : "cursor-text"
      }
      onClick={() => {
        editor?.commands.focus();
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setShowDragOverMsg(true);
      }}
      onDragLeave={(e) => {
        if (e.relatedTarget === null) {
          if (e.shiftKey) {
            setShowDragOverMsg(false);
          } else {
            setTimeout(() => setShowDragOverMsg(false), 2000);
          }
        }
      }}
      onDragEnter={() => {
        setShowDragOverMsg(true);
      }}
    // onDrop removed from here as we handle it globally now
    >
      <div className="px-2.5 pb-1 pt-2">
        <EditorContent
          className={`scroll-container overflow-y-scroll ${props.isMainInput ? "max-h-[70vh]" : ""}`}
          spellCheck={false}
          editor={editor}
          onClick={(event) => {
            event.stopPropagation();
          }}
        />
        <InputToolbar
          isMainInput={props.isMainInput}
          toolbarOptions={props.toolbarOptions}
          activeKey={activeKey}
          hidden={shouldHideToolbar && !props.isMainInput}
          onAddContextItem={() => insertCharacterWithWhitespace("@")}
          onEnter={onEnter}
          onImageFileSelected={(file) => {
            void handleImageFile(ideMessenger, file).then((result) => {
              if (!editor) {
                return;
              }
              if (result) {
                const [_, dataUrl] = result;
                const { schema } = editor.state;
                const node = schema.nodes.image.create({ src: dataUrl });
                editor.commands.command(({ tr }) => {
                  tr.insert(0, node);
                  return true;
                });
              }
            });
          }}
          disabled={isStreaming}
        />
      </div>

      <DragOverlay show={showDragOverMsg} setShow={setShowDragOverMsg} />
      <div id={TIPPY_DIV_ID} className="fixed z-50" />
    </InputBoxDiv>
  );
}

function toolbarOptionsEqual(a?: ToolbarOptions, b?: ToolbarOptions) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.hideAddContext === b.hideAddContext &&
    a.hideImageUpload === b.hideImageUpload &&
    a.hideUseCodebase === b.hideUseCodebase &&
    a.hideSelectModel === b.hideSelectModel &&
    a.enterText === b.enterText
  );
}

const MemoInner = memo(
  TipTapEditorInner,
  (prev, next) =>
    prev.isMainInput === next.isMainInput &&
    prev.placeholder === next.placeholder &&
    prev.historyKey === next.historyKey &&
    prev.inputId === next.inputId &&
    toolbarOptionsEqual(prev.toolbarOptions, next.toolbarOptions) &&
    (prev.availableContextProviders?.length || 0) ===
    (next.availableContextProviders?.length || 0) &&
    (prev.availableSlashCommands?.length || 0) ===
    (next.availableSlashCommands?.length || 0),
);

export function TipTapEditor(props: TipTapEditorProps) {
  return (
    <div className="relative w-full">
      <MemoInner {...props} />
    </div>
  );
}

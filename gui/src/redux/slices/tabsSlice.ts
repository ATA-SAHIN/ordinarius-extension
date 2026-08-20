import { PayloadAction, createSlice } from "@reduxjs/toolkit";

export interface Tab {
  id: string;
  title: string;
  isActive: boolean;
  sessionId?: string;
  /** Multi-Cascade: Whether this tab's session is currently streaming */
  isStreaming?: boolean;
  /** Multi-Cascade: Mode of this tab's session */
  mode?: "chat" | "agent" | "plan" | "background";
}

interface TabsState {
  tabs: Tab[];
  /** Multi-Cascade: Maximum concurrent sessions allowed */
  maxConcurrentSessions: number;
  /** Multi-Cascade: Currently active streaming sessions count */
  activeStreamingCount: number;
}

export const INITIAL_TABS_STATE: TabsState = {
  tabs: [
    {
      id: Date.now().toString(36) + Math.random().toString(36).substring(2),
      title: "Chat 1",
      isActive: true,
    },
  ],
  maxConcurrentSessions: 5,
  activeStreamingCount: 0,
};

export const tabsSlice = createSlice({
  name: "tabs",
  initialState: INITIAL_TABS_STATE,
  reducers: {
    setTabs: (state, action: PayloadAction<Tab[]>) => {
      state.tabs = action.payload;
    },
    updateTab: (
      state,
      action: PayloadAction<{ id: string; updates: Partial<Tab> }>,
    ) => {
      const { id, updates } = action.payload;
      state.tabs = state.tabs.map((tab) =>
        tab.id === id ? { ...tab, ...updates } : tab,
      );
    },
    addTab: (state, action: PayloadAction<Tab>) => {
      state.tabs = state.tabs
        .map((tab) => ({
          ...tab,
          isActive: action.payload.isActive ? false : tab.isActive,
        }))
        .concat(action.payload);
    },
    removeTab: (state, action: PayloadAction<string>) => {
      state.tabs = state.tabs.filter((tab) => tab.id !== action.payload);
    },
    setActiveTab: (state, action: PayloadAction<string>) => {
      state.tabs = state.tabs.map((tab) => ({
        ...tab,
        isActive: tab.id === action.payload,
      }));
    },
    handleSessionChange: (
      state,
      action: PayloadAction<{
        currentSessionId: string;
        currentSessionTitle: string;
        newTabId?: string;
      }>,
    ) => {
      const { currentSessionId, currentSessionTitle, newTabId } =
        action.payload;

      const activeTab = state.tabs.find((tab) => tab.isActive);
      if (!activeTab) return;

      // Current session matches active tab's session
      if (activeTab.sessionId === currentSessionId) {
        state.tabs = state.tabs.map((tab) =>
          tab.id === activeTab.id
            ? { ...tab, title: currentSessionTitle }
            : tab,
        );
        return;
      }

      // Check if there's another tab with the same session ID
      const existingTabWithSession = state.tabs.find(
        (tab) => tab.sessionId === currentSessionId,
      );
      if (existingTabWithSession) {
        // Activate the existing tab and update its title
        // Remove any unassigned tabs
        state.tabs = state.tabs
          .filter(
            (tab) => tab.sessionId || tab.id === existingTabWithSession.id,
          )
          .map((tab) => ({
            ...tab,
            isActive: tab.id === existingTabWithSession.id,
            title:
              tab.sessionId === currentSessionId
                ? currentSessionTitle
                : tab.title,
          }));
        return;
      }

      // Active tab has no session ID
      if (!activeTab.sessionId) {
        state.tabs = state.tabs.map((tab) =>
          tab.id === activeTab.id
            ? {
                ...tab,
                sessionId: currentSessionId,
                title: currentSessionTitle,
              }
            : tab,
        );
      } else {
        // Active tab has a session ID, create new tab
        state.tabs = state.tabs
          .map((tab) => ({ ...tab, isActive: false }))
          .concat({
            id:
              newTabId ||
              Date.now().toString(36) + Math.random().toString(36).substring(2),
            title: currentSessionTitle,
            isActive: true,
            sessionId: currentSessionId,
          });
      }
    },
    // Multi-Cascade actions (Windsurf parity)
    setTabStreaming: (
      state,
      action: PayloadAction<{ tabId: string; isStreaming: boolean }>,
    ) => {
      const { tabId, isStreaming } = action.payload;
      state.tabs = state.tabs.map((tab) =>
        tab.id === tabId ? { ...tab, isStreaming } : tab,
      );
      state.activeStreamingCount = state.tabs.filter((t) => t.isStreaming).length;
    },
    setTabMode: (
      state,
      action: PayloadAction<{ tabId: string; mode: Tab["mode"] }>,
    ) => {
      const { tabId, mode } = action.payload;
      state.tabs = state.tabs.map((tab) =>
        tab.id === tabId ? { ...tab, mode } : tab,
      );
    },
    setMaxConcurrentSessions: (state, action: PayloadAction<number>) => {
      state.maxConcurrentSessions = action.payload;
    },
  },
});

export const {
  setTabs,
  updateTab,
  addTab,
  removeTab,
  setActiveTab,
  handleSessionChange,
  setTabStreaming,
  setTabMode,
  setMaxConcurrentSessions,
} = tabsSlice.actions;

export default tabsSlice.reducer;

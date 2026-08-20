import { createAsyncThunk } from "@reduxjs/toolkit";
import {
  abortStream,
  clearDanglingMessages,
  ordinariusRunTraceFinish,
  setInactive,
} from "../slices/sessionSlice";
import { ThunkApiType } from "../store";

export const cancelStream = createAsyncThunk<void, undefined, ThunkApiType>(
  "chat/cancelStream",
  async (messages, { dispatch, extra, getState }) => {
    const trace = getState().session.ordinariusRunTrace;
    if (trace.phase === "running" && trace.correlationId) {
      dispatch(
        ordinariusRunTraceFinish({
          correlationId: trace.correlationId,
          ok: false,
        }),
      );
    }
    dispatch(setInactive());
    dispatch(abortStream());

    // Clear any dangling incomplete tool calls, thinking messages, etc.
    dispatch(clearDanglingMessages());
  },
);

import React, { useEffect } from "react";
import { HoverDiv, HoverTextDiv } from "./StyledComponents";

interface DragOverlayProps {
  show: boolean;
  setShow: (show: boolean) => void;
}

export const DragOverlay: React.FC<DragOverlayProps> = ({ show, setShow }) => {
  useEffect(() => {
    const overListener = (event: DragEvent) => {
      if (event.shiftKey) return;
      event.preventDefault();
      setShow(true);
    };
    document.addEventListener("dragenter", overListener);
    document.addEventListener("dragover", overListener);

    const leaveListener = (event: DragEvent) => {
      event.preventDefault();
      if (event.shiftKey) {
        setShow(false);
      } else {
        setTimeout(() => setShow(false), 2000);
      }
    };
    document.addEventListener("dragleave", leaveListener);

    return () => {
      document.removeEventListener("dragenter", overListener);
      document.removeEventListener("dragover", overListener);
      document.removeEventListener("dragleave", leaveListener);
    };
  }, []);

  if (!show) return null;

  return (
    <>
      <HoverDiv />
      <HoverTextDiv>Drop file to attach</HoverTextDiv>
    </>
  );
};

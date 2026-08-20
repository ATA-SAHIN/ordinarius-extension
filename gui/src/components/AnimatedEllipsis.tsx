import styled, { keyframes } from "styled-components";

const ellipsisAnimation = keyframes`
  0% { width: 0; }
  33% { width: 0.33em; }
  66% { width: 0.66em; }
  100% { width: 1em; }
`;

export const AnimatedEllipsis = styled.span`
  display: inline-block;
  width: 1em; /* Fixed width to match the maximum animation width */

  &::after {
    content: "...";
    display: inline-block;
    overflow: hidden;
    vertical-align: bottom;
    animation: ${ellipsisAnimation} 2s infinite;
    width: 0;
  }
`;

/**
 * Premium "shimmer" sweep used for thinking / loading states.
 * A light highlight glides across the text, Claude/Cursor style.
 */
const shimmerSweep = keyframes`
  0% { background-position: 200% center; }
  100% { background-position: -200% center; }
`;

export const ShimmerText = styled.span`
  display: inline-block;
  font-weight: 500;
  background: linear-gradient(
    90deg,
    var(--vscode-descriptionForeground, #8b8b8b) 0%,
    var(--vscode-descriptionForeground, #8b8b8b) 35%,
    var(--vscode-foreground, #f4f4f4) 50%,
    var(--vscode-descriptionForeground, #8b8b8b) 65%,
    var(--vscode-descriptionForeground, #8b8b8b) 100%
  );
  background-size: 200% auto;
  background-clip: text;
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  animation: ${shimmerSweep} 2.4s linear infinite;
`;

export default AnimatedEllipsis;

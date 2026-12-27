"use client";

import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const ToolbarSlotContext = createContext<HTMLDivElement | null>(null);

export function ToolbarPortal({ children }: { children: ReactNode }) {
  const slot = useContext(ToolbarSlotContext);
  if (!slot) return null;
  return createPortal(children, slot);
}

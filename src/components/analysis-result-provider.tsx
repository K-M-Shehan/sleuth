"use client";

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import type { AnalysisResult } from "@/lib/analysis/types";

interface AnalysisResultContextValue {
  result: AnalysisResult | null;
  setResult: (result: AnalysisResult) => void;
}

const AnalysisResultContext = createContext<AnalysisResultContextValue | null>(
  null,
);

export function AnalysisResultProvider({ children }: { children: ReactNode }) {
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const value = useMemo(() => ({ result, setResult }), [result]);

  return (
    <AnalysisResultContext.Provider value={value}>
      {children}
    </AnalysisResultContext.Provider>
  );
}

export function useAnalysisResult(): AnalysisResultContextValue {
  const context = useContext(AnalysisResultContext);
  if (context === null) {
    throw new Error(
      "useAnalysisResult must be used within AnalysisResultProvider",
    );
  }
  return context;
}

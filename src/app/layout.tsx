import type { Metadata } from "next";
import { AnalysisResultProvider } from "@/components/analysis-result-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sleuth — Every codebase has a story. Uncover it.",
  description:
    "Sleuth is a private, evidence-backed investigation of a software project's structure, dependencies, and unfinished work.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        <AnalysisResultProvider>{children}</AnalysisResultProvider>
      </body>
    </html>
  );
}

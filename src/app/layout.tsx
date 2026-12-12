import type { Metadata } from "next";
import { AnalysisResultProvider } from "@/components/analysis-result-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Digital Archaeologist",
  description: "Evidence-backed software repository investigations",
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

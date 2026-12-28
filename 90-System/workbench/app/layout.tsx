import type { Metadata } from "next";
import "katex/dist/katex.min.css";
import "./globals.css";
import { FileDropGuard } from "@/components/file-drop-guard";
import { Toaster } from "@/components/ui/sonner";

export const metadata: Metadata = {
  title: "UNNCStudy · 个人学习工作台",
  description: "课程、任务与主动回忆的个人桌面工作台",
  other: {
    "codex-preview": "development",
  },
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">
        {children}
        <FileDropGuard />
        <Toaster position="top-right" />
      </body>
    </html>
  );
}

import type { Metadata } from "next";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getAppPreferences } from "@/lib/api";
import "./globals.css";

export const metadata: Metadata = {
  title: "Bower — Design Style Archive",
  description: "Local-first Apple Studio design style archive — curated by AI, owned by you.",
  icons: {
    icon: "/BowerLogo.png",
    apple: "/BowerLogo.png",
  },
};

const THEME_INIT_SCRIPT = `(() => {
  try {
    const stored = window.localStorage.getItem("bower-theme");
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const shouldDark = stored === "dark" || (stored !== "light" && prefersDark);
    document.documentElement.classList.toggle("dark", shouldDark);
    document.documentElement.dataset.theme = shouldDark ? "dark" : "light";
  } catch {}
})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const uiLanguage = await getAppPreferences()
    .then((result) => result.data.ui_language)
    .catch(() => "zh-CN" as const);

  return (
    <html lang={uiLanguage} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="bg-background text-foreground font-body antialiased selection:bg-primary/15">
        <TooltipProvider delayDuration={240}>
          {children}
        </TooltipProvider>
      </body>
    </html>
  );
}

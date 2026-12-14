import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Chat",
  description: "A small chat app for any OpenAI-compatible model server.",
  icons: { icon: "/icon.svg", apple: "/apple-icon.png" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#212121" },
  ],
};

// Before paint: light or dark from the saved theme (Settings › Appearance; missing, the system's),
// and mark the desktop app so the page leaves room for the window's traffic lights. The page sets
// data-theme when the setting changes; the system's change is followed while it's "system".
const boot = `(function(){var d=document.documentElement;var m=matchMedia('(prefers-color-scheme: dark)');try{d.dataset.theme=JSON.parse(localStorage.getItem('chat-app:settings')||'{}').theme||'system'}catch(e){d.dataset.theme='system'}function s(){var t=d.dataset.theme;d.classList.toggle('dark',t==='dark'||(t!=='light'&&m.matches))}s();m.addEventListener('change',s);new MutationObserver(s).observe(d,{attributes:true,attributeFilter:['data-theme']});if(window.chatAppDesktop)d.dataset.desktop='1'})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: boot }} />
      </head>
      <body className="h-full">
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  );
}

import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Visual2Code",
  description: "Your business website, ready in minutes: from a picture, a website you like or a few words. Change it, publish it and take payments, no coding needed.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {/* Sign-in, sessions, the account menu and team switching all come
            from Clerk; see proxy.ts for which pages require signing in. */}
        <ClerkProvider>{children}</ClerkProvider>
      </body>
    </html>
  );
}

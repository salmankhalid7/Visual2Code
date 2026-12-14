"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * "Talk to edit": speak a change instead of typing it. Uses the browser's own
 * speech recognition (Chrome, Edge, Safari); the words appear in the message
 * box as you speak, to check before sending. Hidden where the browser can't.
 */

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};
type RecognitionClass = new () => Recognition;

function recognitionClass(): RecognitionClass | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const LANGUAGES: { code: string; label: string }[] = [
  { code: "en-US", label: "English" },
  { code: "ur-PK", label: "اردو Urdu" },
  { code: "hi-IN", label: "हिन्दी Hindi" },
  { code: "ar-SA", label: "العربية Arabic" },
  { code: "es-ES", label: "Español" },
  { code: "fr-FR", label: "Français" },
  { code: "de-DE", label: "Deutsch" },
  { code: "pt-BR", label: "Português" },
  { code: "it-IT", label: "Italiano" },
  { code: "tr-TR", label: "Türkçe" },
  { code: "id-ID", label: "Bahasa Indonesia" },
  { code: "bn-BD", label: "বাংলা Bengali" },
  { code: "zh-CN", label: "中文" },
  { code: "ja-JP", label: "日本語" },
];
const STORAGE_KEY = "v2c-voice-language";

function savedLanguage(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && LANGUAGES.some((l) => l.code === saved)) return saved;
  } catch { /* storage blocked */ }
  const browser = typeof navigator === "undefined" ? "en" : navigator.language.toLowerCase();
  return LANGUAGES.find((l) => l.code.toLowerCase() === browser)?.code
    ?? LANGUAGES.find((l) => l.code.slice(0, 2) === browser.slice(0, 2))?.code
    ?? "en-US";
}

const noSubscribe = () => () => {};

const ERRORS: Record<string, string> = {
  "not-allowed": "Allow the microphone for this site (the icon in the address bar), then try again.",
  "service-not-allowed": "Allow the microphone for this site (the icon in the address bar), then try again.",
  "audio-capture": "No microphone found. Plug one in or check your sound settings.",
  network: "Voice typing needs an internet connection.",
  "language-not-supported": "This browser can't listen in that language. Pick another one.",
};

export function VoiceButton({ value, onChange, disabled }: {
  value: string;
  onChange: (text: string) => void;
  disabled?: boolean;
}) {
  const supported = useSyncExternalStore(noSubscribe, () => recognitionClass() !== null, () => false);
  const [listening, setListening] = useState(false);
  // Only shown while listening, so the server's default never shows.
  const [language, setLanguage] = useState(() => (typeof window === "undefined" ? "en-US" : savedLanguage()));
  const [error, setError] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  // The message box's text when listening started; what's said is added after it.
  const base = useRef("");
  const latest = useRef(value);
  useEffect(() => { latest.current = value; }, [value]);

  useEffect(() => () => recognition.current?.abort(), []);

  useEffect(() => {
    if (disabled) recognition.current?.stop();
  }, [disabled]);

  if (!supported) return null;

  function start() {
    const Class = recognitionClass();
    if (!Class) return;
    setError(null);
    const r = new Class();
    r.lang = language;
    r.continuous = true;
    r.interimResults = true;
    // Earlier text gets a full stop, so a new spoken sentence doesn't run into it.
    const before = latest.current.trimEnd();
    base.current = before && !/[.!?,;:。！？،؟]$/.test(before) ? `${before}.` : before;
    let finals = "";
    r.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finals += result[0].transcript;
        else interim += result[0].transcript;
      }
      const spoken = `${finals}${interim}`.trim().replace(/\s+/g, " ");
      const text = spoken ? spoken[0].toUpperCase() + spoken.slice(1) : "";
      onChange(base.current && text ? `${base.current} ${text}` : base.current || text);
    };
    r.onerror = (event) => {
      if (event.error !== "aborted" && event.error !== "no-speech") setError(ERRORS[event.error] ?? "Couldn't hear you. Try again.");
    };
    r.onend = () => {
      setListening(false);
      recognition.current = null;
    };
    recognition.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      setError("Couldn't start the microphone. Try again.");
    }
  }

  function pickLanguage(code: string) {
    setLanguage(code);
    try { localStorage.setItem(STORAGE_KEY, code); } catch { /* storage blocked */ }
    recognition.current?.stop();
  }

  return (
    <>
      <button
        type="button"
        onClick={() => (listening ? recognition.current?.stop() : start())}
        disabled={disabled && !listening}
        aria-pressed={listening}
        title={listening ? "Stop listening" : "Talk instead of typing. Your browser turns speech into text."}
        className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm disabled:opacity-40 ${listening
          ? "border-red-600 bg-red-600 text-white"
          : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"}`}
      >
        <svg aria-hidden viewBox="0 0 24 24" className={`h-4 w-4 ${listening ? "animate-pulse" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
        {listening ? "Stop" : "Talk"}
      </button>
      {listening && (
        <select
          aria-label="Language you're speaking"
          value={language}
          onChange={(e) => pickLanguage(e.target.value)}
          className="rounded border border-zinc-300 bg-white px-1 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
        >
          {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
        </select>
      )}
      {error && <span role="alert" className="basis-full text-xs text-red-600">{error}</span>}
    </>
  );
}

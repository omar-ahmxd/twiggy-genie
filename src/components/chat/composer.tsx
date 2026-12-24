"use client";

import { useEffect, useState, type FormEvent } from "react";
import { MicIcon, SendIcon, SpeakerIcon, StopIcon } from "../icons";
import { keysOf } from "../labels";
import { mustCheck, useDictation, VOICE_LANGUAGES, type useSpeech, type VoiceLanguage } from "./use-voice";

type Props = {
  busy: boolean;
  /** A bill is waiting for an answer, so spoken words wait for a tap on Send. */
  awaitingAnswer: boolean;
  /** The same at this very moment, and also true while a bill is on its way. */
  billOpenNow: () => boolean;
  language: VoiceLanguage;
  onLanguage: (language: VoiceLanguage) => void;
  speech: ReturnType<typeof useSpeech>;
  /** If it was not sent, the text stays in the box. `why` tells the user what to do. */
  onSend: (text: string) => { sent: boolean; why?: string };
  onStop: () => void;
};

const CHECK_WORDS = "Is this right? Nothing happens until you tap Send.";

export function Composer({ busy, awaitingAnswer, billOpenNow, language, onLanguage, speech, onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const [toCheck, setToCheck] = useState<string | null>(null);
  const dictation = useDictation(language, setText, (words, whole) => {
    if (mustCheck(words, { whole, billOpen: awaitingAnswer || billOpenNow() })) setToCheck(CHECK_WORDS); else send(words);
  });
  const hint = dictation.listening ? (awaitingAnswer ? "When you finish, check the words and tap Send." : null)
    : text ? toCheck : null;

  // Another button was tapped while the user spoke. The microphone must be closed before Genie reads the reply aloud.
  const { cancel } = dictation;
  useEffect(() => { if (busy) cancel(); }, [busy, cancel]);

  function send(value: string) {
    if (!value.trim() || busy) return;
    const { sent, why } = onSend(value.trim());
    setToCheck(why ?? null);
    if (sent) setText("");
  }
  function finish() {
    if (dictation.listening) dictation.stop(); else send(text);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    finish();
  }
  function toggleMic() {
    if (dictation.listening) return dictation.stop();
    setToCheck(null);
    dictation.start();
  }

  return (
    <form onSubmit={submit} className="border-t border-steel-200 bg-white px-3 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-6 short:min-w-0 short:flex-1 short:border-0 short:px-2 short:pt-1 short:pb-[max(0.25rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-3xl short:flex short:max-w-none short:flex-wrap short:items-center short:gap-x-2">
        {hint && <p role="status" className="mb-2 basis-full font-semibold text-leaf-800 short:mb-1 short:text-sm">{hint}</p>}
        <div className={`flex min-w-0 flex-1 items-end gap-1 rounded-xl border-2 bg-white p-1 focus-within:border-leaf-600 ${dictation.listening ? "border-mirch" : "border-steel-400"}`}>
          {dictation.supported && (
            <button type="button" onClick={toggleMic} disabled={busy} aria-pressed={dictation.listening} aria-label={dictation.listening ? "Stop listening" : "Speak your order"} className={`icon-btn ${dictation.listening ? "bg-mirch text-white hover:bg-mirch" : "text-leaf-800"}`}>
              <MicIcon />
            </button>
          )}
          <label htmlFor="message" className="sr-only">Message to Genie</label>
          <textarea
            id="message" rows={1} maxLength={2000} value={text} enterKeyHint="send"
            placeholder={dictation.listening ? "Listening" : "What would you like?"}
            onChange={(e) => {
              dictation.cancel(); // typing wins, or the next spoken word would replace it
              setText(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (!e.repeat) finish(); // a key that is only being held says nothing new
            }}
            className="field-sizing-content max-h-32 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-base leading-6 outline-none placeholder:text-steel-600"
          />
          {busy ? (
            <button type="button" onClick={(e) => { if (e.detail < 2) onStop(); }} aria-label="Stop the reply" className="icon-btn bg-ink text-white hover:bg-ink"><StopIcon /></button>
          ) : (
            <button type="submit" disabled={!text.trim()} aria-label="Send" className="icon-btn bg-leaf-800 text-white hover:bg-leaf-950 disabled:bg-steel-200 disabled:text-steel-600"><SendIcon /></button>
          )}
        </div>
        <div className="flex min-h-11 flex-wrap items-center gap-x-4 text-sm text-steel-600 short:gap-x-1">
          {dictation.supported ? (
            <label className="flex items-center gap-1">
              <span className="short:sr-only">Speak in</span>
              <select value={language} disabled={dictation.listening} onChange={(e) => onLanguage(e.target.value as VoiceLanguage)} className="min-h-9 rounded bg-transparent font-semibold text-ink">
                {keysOf(VOICE_LANGUAGES).map((l) => <option key={l} value={l}>{VOICE_LANGUAGES[l]}</option>)}
              </select>
            </label>
          ) : <span className="short:hidden">Voice input works in Chrome, Edge and Safari, and in Firefox on a computer.</span>}
          {speech.supported && (
            <button type="button" onClick={speech.toggle} aria-pressed={speech.on} className="flex min-h-11 items-center gap-1 font-semibold text-ink short:min-w-11 short:justify-center">
              <SpeakerIcon off={!speech.on} /> <span className="short:sr-only">Read replies aloud: {speech.on ? "on" : "off"}</span>
            </button>
          )}
          {dictation.error && <span role="alert" className="text-mirch short:basis-full">{dictation.error}</span>}
        </div>
      </div>
    </form>
  );
}

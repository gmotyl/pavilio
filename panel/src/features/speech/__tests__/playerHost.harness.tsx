/**
 * The speech provider with inert ports, for suites about the player. They mock
 * `../useSpeechHost` with `stubHostModule` (and the two document-wide hooks), then
 * drive the run by `setRun`.
 */
import { act } from "@testing-library/react";
import { type ComponentProps, type ReactNode } from "react";
import { SpeechHostProvider } from "../SpeechHostProvider";
import type { SpeechHost } from "../useSpeechHost";
import { setStubHost } from "./playerHost.stub";
import { makeSpeech } from "./speech.harness";

setStubHost(makeSpeech());

/** What the host says is speaking or paused from now on. */
export function setRun(run: Partial<SpeechHost>): void {
  act(() => setStubHost(makeSpeech(run)));
}

export function PlayerHost({
  children,
  ...ports
}: { children?: ReactNode } & Partial<ComponentProps<typeof SpeechHostProvider>>) {
  return (
    <SpeechHostProvider
      sessionOf={() => undefined}
      isSessionOpen={() => true}
      focusedCell={{ read: () => null, readStandalone: () => null, subscribe: () => () => {} }}
      drawerVisible={false}
      onArrival={() => {}}
      answerWaiting={{
        transportBack: () => "none",
        transportForward: () => "moved",
        snapshot: () => ({ waiting: false, pending: false }),
      }}
      voiceFor={() => "a-voice"}
      languageFor={() => "en"}
      {...ports}
    >
      {children}
    </SpeechHostProvider>
  );
}

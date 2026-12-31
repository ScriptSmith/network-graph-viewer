/**
 * The app with a page to itself, which may be a kiosk in somebody else's.
 *
 * This is the part that outlives a crash. The reader gets a message from the
 * `ErrorBoundary`, and a button to start over if there is anything they could
 * open then. The app also comes back for whatever brings another graph: a new
 * link in the address bar, or a message from the page around a kiosk. That page
 * is told of the crash, and is answered here until the app is back.
 */
import { useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { parseHostCommand, sendReady, sendToHost, type HostCommand } from "./lib/hostBridge";
import { readUrlSource, withoutUrlSource } from "./lib/io";
import { readKiosk, type KioskOptions } from "./lib/kiosk";

/**
 * A graph that crashed the app came in from somewhere, and on a page that
 * somewhere is the address bar. Taking the link out first is what makes the
 * remount an empty graph rather than the same crash a second time.
 */
const clearAddress = () => window.history.replaceState(null, "", withoutUrlSource());

/** Tells the page around a kiosk of a crash, and takes its messages until the app is back. */
function answerHost(kiosk: KioskOptions, error: Error, restart: () => void): () => void {
  const fail = (message: string) => sendToHost({ type: "error", message });
  fail(`The graph could not be drawn: ${error.message}`);

  const onMessage = (e: MessageEvent) => {
    if (e.source === null || e.source !== window.parent) return;
    let command: HostCommand | null;
    try {
      command = parseHostCommand(e.data);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
      return;
    }
    switch (command?.type) {
      case "load":
      case "link":
      case "sample":
        clearAddress();
        // Rendered at once, so that the app is there to hear the message the
        // second time, and ahead of any that came with it.
        flushSync(restart);
        window.dispatchEvent(new MessageEvent("message", { data: e.data, source: window.parent }));
        break;
      case "layout":
        kiosk.layout = command.id;
        break;
      case "theme":
        kiosk.theme = command.theme;
        break;
      case "select":
        if (command.id !== null) fail("No graph is open to select a node in.");
        break;
      case "ping":
        sendReady();
        break;
    }
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

export function Page() {
  const [kiosk] = useState(() => readKiosk());

  // Sent once, from here, and not each time the app is mounted. A host that
  // answers it with the graph that crashed would never get out of the crash.
  useEffect(() => {
    if (kiosk) sendReady();
  }, [kiosk]);

  const handleCrash = useCallback(
    (error: Error, restart: () => void) => {
      const onHashChange = () => {
        if (readUrlSource() !== null) restart();
      };
      window.addEventListener("hashchange", onHashChange);
      const deafen = kiosk && answerHost(kiosk, error, restart);
      return () => {
        window.removeEventListener("hashchange", onHashChange);
        deafen?.();
      };
    },
    [kiosk],
  );

  return (
    <ErrorBoundary onReset={clearAddress} onCrash={handleCrash} messageOnly={kiosk !== null}>
      <App kiosk={kiosk} />
    </ErrorBoundary>
  );
}

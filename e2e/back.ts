// One step back at a time (#194). Going back is asynchronous: when the window isn't visible, as on
// the factory Mac, a second step asked for before the first has happened can get lost. The app then
// stays one screen short, and what the spec looks for next is on a hidden screen.
import { $, browser } from "@wdio/globals";

/** How many screens are on top of the first one: the navigator keeps it in history (Navigator.tsx). */
const depth = () => browser.execute(() => (history.state as { depth: number }).depth);

async function step(goBack: () => Promise<unknown>) {
  const before = await depth();
  await goBack();
  await browser.waitUntil(async () => (await depth()) !== before, {
    timeoutMsg: `the app did not go back from depth ${before}`,
  });
}

/** As the browser's back button. */
export const back = () => step(() => browser.execute(() => history.back()));

/** With the header's Back or Close. */
export const headerBack = () => step(() => $('[data-testid="header-leading"]').click());

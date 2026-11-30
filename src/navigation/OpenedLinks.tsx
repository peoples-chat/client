import { useEffect, useRef } from "react";
import { followOpenedLinks } from "../platform";
import { useAppState } from "../state";
import { useNavigation } from "./Navigator";
import { screenForLink } from "./screens";

/**
 * Opens each invite link tapped in another app (#72): the person's profile, where the user adds
 * or messages them (#189). Without an account, the screen for someone who was invited (#95).
 */
export function OpenedLinks() {
  const navigation = useNavigation();
  const { account } = useAppState();
  const latest = useRef({ navigation, hasAccount: account !== null });
  latest.current = { navigation, hasAccount: account !== null };

  useEffect(() => {
    // An effect that has ended opens nothing. Without this, development builds open the link that
    // started the app twice, since React's StrictMode runs the effect twice.
    let active = true;
    function open(link: string) {
      if (!active) return;
      const { navigation, hasAccount } = latest.current;
      const screen = screenForLink(link, hasAccount);
      if (navigation.current.name === screen.name) navigation.replace(screen);
      else navigation.push(screen);
    }

    let stop: (() => void) | null = null;
    followOpenedLinks(open).then(
      (unlisten) => {
        if (active) stop = unlisten;
        else unlisten();
      },
      (error) => console.warn("Links that open the app are not followed:", error),
    );
    return () => {
      active = false;
      stop?.();
    };
  }, []);

  return null;
}

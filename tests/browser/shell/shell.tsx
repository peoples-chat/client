// SPDX-License-Identifier: AGPL-3.0-only
// The shell with stand-ins for the screens that other tasks build, so that the browser tests can walk through it.
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { reportNetwork } from "../../../src/app/connectivity";
import { useApp, useNavigation } from "../../../src/app/context";
import { appScreens, ChatsEmptyPane, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import { BackendProvider } from "../../../src/backend/context";
import { fakePeople } from "../../../src/backend/fake";
import { fakeBackendFromUrl } from "../../../src/backend/fake/fromUrl";
import { DetailsHeader, PaneHeader } from "../../../src/shell/headers";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";
import { Avatar, IconButton, ListRow, toasts } from "../../../src/ui";

const names = [
  "Astrid Holm", "Jonas Kjær", "Sofie Lund", "Mikkel Østergaard", "Karen Winther", "Lars Bak", "Mor", "Anna Beck",
  "Bo Dam", "Clara Elm", "Dorte Friis", "Erik Gram", "Freja Hald", "Gustav Iversen", "Hanne Juhl", "Ida Krogh",
];

function List({ collapsed }: { collapsed: boolean }) {
  const { navigation } = useApp();
  const { items } = useNavigation();
  return names.map((name) =>
    collapsed ? (
      <button key={name} type="button" aria-label={name} style={{ padding: "4px 18px" }} onClick={() => navigation.select(name)}>
        <Avatar name={name} size={48} />
      </button>
    ) : (
      <ListRow
        key={name}
        label={name}
        avatar={<Avatar name={name} size={48} />}
        selected={items.chats === name}
        data-testid={`row-${name}`}
        onClick={() => navigation.select(name)}
      />
    ),
  );
}

function Pane({ id }: { id: string }) {
  const { navigation } = useApp();
  return (
    <>
      <PaneHeader
        actions={<IconButton icon="info" label="Chat details" data-testid="open-details" onClick={() => navigation.setDetails(true)} />}
      >
        <Avatar name={id} size={40} />
        <h2 style={{ fontSize: 17, fontWeight: 600 }}>{id}</h2>
      </PaneHeader>
      <ListRow label="Succeed" data-testid="toast-success" onClick={() => toasts.success({ title: "Copied" })} />
      <ListRow
        label="Fail"
        data-testid="toast-error"
        onClick={() => toasts.error({ title: "Could not send", message: "Something went wrong. Please try again." })}
      />
    </>
  );
}

const screens: Screens = {
  sections: {
    ...appScreens.sections,
    chats: {
      List,
      ListActions: () => <IconButton icon="pencil" label="New chat" />,
      Pane,
      Details: ({ id }) => (
        <>
          <DetailsHeader title="Chat details" />
          <ListRow label={id} avatar={<Avatar name={id} size={40} />} />
        </>
      ),
      EmptyPane: () => <ChatsEmptyPane hasChats />,
      collapsible: true,
    },
  },
};

const self = {
  accountRef: "emil",
  accountIdHex: fakePeople[0]?.accountIdHex ?? "",
  displayName: "Emil Dahl",
  signedOut: false,
};
const accounts = { load: async () => [self] };

const backend = fakeBackendFromUrl(window.location.search);
// As the app's own page does (ConnectedApp): the fake hears what the web view says of the network.
reportNetwork(backend);
createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <App screens={screens} accounts={accounts} />
  </BackendProvider>,
);

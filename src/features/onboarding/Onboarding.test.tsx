// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { useSession } from "../../app/context";
import { appScreens, type Screens } from "../../app/screens";
import { BackendProvider } from "../../backend/context";
import type { CommandError } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople, fakePhone } from "../../backend/fake";
import { SignUpProvider } from "./context";
import { Onboarding, type OnboardingProps } from "./Onboarding";
import { type CropSource, PhotoError, type PhotoTools } from "./photo";
import { createSignUp } from "./signUp";
import { stampPhoto } from "./stampPhoto";
import { backendAccounts } from "./setup/fakeSource";
import { deviceSettings } from "../../backend/deviceSettings";

// jsdom loads no pictures, so no stamp can be drawn; who signs up goes on without one. The browser tests draw them.
vi.mock("./stampPhoto", () => ({
  suggestedStamp: () => ({ pattern: "weave", ink: "leaf" }),
  stampPhoto: vi.fn(async () => Promise.reject(new Error("no pictures here"))),
}));

let backend: FakeBackend;
/** A failure whose details the page never shows. */
const failure: CommandError = { code: "Publish", details: "secret details" };

/** A fake back end without accounts yet. */
function newInstall(options: Parameters<typeof createFakeBackend>[1] = {}) {
  backend = createFakeBackend({}, options);
  backend.setAccounts([]);
}

/** The back end's accounts; the one the sign-up made is the last. */
const accounts = async () => (await unwrap(backend.commands.listAccounts())).accounts;
const made = async () => (await accounts()).at(-1);

/** What an earlier run left in the journal: the profile is made, and its setup was under way. */
const leftJournal = (accountIdHex: string) =>
  JSON.stringify({
    ...{ version: 1, id: "left", revision: 1, displayName: "Ada", photo: null, uploadedPhotoUrl: null },
    ...{ accountRef: accountIdHex, accountIdHex, baselineAccountIds: [], stage: "setup" },
  });
let active: string | null = null;
const opened: string[] = [];
const released = vi.fn();
const source: CropSource = { url: "blob:a", width: 800, height: 400, image: {} as CanvasImageSource, release: released };
const cropped = { data: "AQID", mediaType: "image/jpeg", dim: "1024x1024" };
let photos: { open: ReturnType<typeof vi.fn<PhotoTools["open"]>>; crop: ReturnType<typeof vi.fn<PhotoTools["crop"]>> };
const agreements = { termsOfService: "https://example.com/terms", acceptableUse: "https://example.com/use" };

function SignIn({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" onClick={onClose}>
      Close sign-in
    </button>
  );
}

function show(props: OnboardingProps = {}, signUp = createSignUp({ backend, photos }), chats: ReactNode = null) {
  const screens: Screens = {
    ...appScreens,
    Onboarding: () => <Onboarding SignIn={SignIn} {...props} />,
    sections: {
      ...appScreens.sections,
      chats: {
        List: function List() {
          active = useSession().activeAccountRef;
          return (
            <>
              <p>Signed in</p>
              {chats}
            </>
          );
        },
      },
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={signUp}>
          <App screens={screens} accounts={signUp.accounts(backendAccounts(backend))} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

const field = (id: string) => screen.getByTestId<HTMLInputElement>(id);
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const submit = () => press("continue");

/** The form as it opens: the name is empty. */
async function openEmptyForm(props?: OnboardingProps) {
  show(props);
  fireEvent.click(await screen.findByTestId("create-account"));
  await screen.findByTestId("continue");
}

/** The form with a name typed in, so that Continue can be pressed. */
async function openForm(props?: OnboardingProps) {
  await openEmptyForm(props);
  type("name", "Ada");
}

const choosePhoto = () =>
  fireEvent.change(screen.getByTestId("photo-file"), { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });

async function addPhoto() {
  choosePhoto();
  fireEvent.click(await screen.findByTestId("crop-done"));
  await waitFor(() => expect(screen.queryByTestId("crop")).toBeNull());
}

const alert = async (id: string) => within(await screen.findByTestId(id));

beforeEach(() => {
  localStorage.clear();
  newInstall();
  active = null;
  opened.length = 0;
  released.mockClear();
  photos = {
    open: vi.fn<PhotoTools["open"]>(async (file) => {
      opened.push(file.name);
      return source;
    }),
    crop: vi.fn<PhotoTools["crop"]>(async () => cropped),
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("welcome", () => {
  it("names the app and has the two ways in", async () => {
    show();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("peoples.chat");
    expect(screen.getByText("Private messages that keep working when the internet doesn’t.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "I’m new here" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "I already have a profile" }));
    fireEvent.click(screen.getByText("Close sign-in"));
    expect(screen.getByTestId("welcome")).toBeTruthy();
  });

  it("speaks of a new user and profiles, never of an account (#1002, board 1.1.1)", async () => {
    show();
    const welcome = await screen.findByTestId("welcome");
    expect(screen.getByTestId("create-account").textContent).toBe("I’m new here");
    expect(screen.getByTestId("sign-in").textContent).toBe("I already have a profile");
    expect(screen.getByText("No phone number or email. Just you.")).toBeTruthy();
    expect(welcome.textContent).not.toMatch(/account/i);
  });

  it("has no way to sign in while there is none", async () => {
    show({ SignIn: undefined });
    await screen.findByTestId("create-account");
    expect(screen.queryByTestId("sign-in")).toBeNull();
  });

  it("asks once to agree to the terms, when there are any", async () => {
    show({ terms: agreements });
    const agree = await screen.findByRole("button", { name: "Agree & continue" });
    expect(screen.getByTestId("terms").textContent).toBe(
      "Welcome to peoples.chatBy continuing, you agree to our Terms of service and Acceptable use policy.",
    );
    expect(screen.getByRole("link", { name: "Terms of service" }).getAttribute("href")).toBe(agreements.termsOfService);
    expect(screen.getByRole("link", { name: "Acceptable use policy" }).getAttribute("href")).toBe(agreements.acceptableUse);
    expect(screen.queryByTestId("create-account")).toBeNull();
    fireEvent.click(agree);
    expect(document.activeElement).toBe(screen.getByTestId("create-account"));
    expect(deviceSettings().acceptedTerms).toBe(true);
    cleanup();
    show({ terms: agreements });
    await screen.findByTestId("create-account");
    expect(screen.queryByTestId("terms")).toBeNull();
  });

  it("comes before a computer's code to link, which opens a session on a relay (#413)", async () => {
    show({ terms: agreements, linksDevices: true });
    await screen.findByTestId("terms");
    expect(screen.queryByTestId("link-code")).toBeNull();
    expect(backend.calls("showLinkCode")).toEqual([]);
    fireEvent.click(screen.getByTestId("agree"));
    fireEvent.click(await screen.findByTestId("sign-in"));
    expect(await screen.findByTestId("link-code")).toBeTruthy();
    expect(backend.calls("showLinkCode")).toHaveLength(1);
  });

  it("keeps the Welcome for another profile on a computer: no code (#413)", async () => {
    show({ linksDevices: true, addingProfile: { onClose: () => {}, onDone: () => {} } });
    await screen.findByTestId("create-account");
    expect(screen.getByTestId("create-account").textContent).toBe("I’m new here");
    expect(screen.queryByTestId("link-code")).toBeNull();
    expect(backend.calls("showLinkCode")).toEqual([]);
  });

  it("asks nobody who adds another profile, and goes back", async () => {
    const onClose = vi.fn();
    show({ terms: agreements, addingProfile: { onClose, onDone: () => {} } });
    await screen.findByTestId("create-account");
    expect(screen.queryByTestId("terms")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("welcome back (#1002, board 1.1.2)", () => {
  it("opens the key form directly while the key is the only real way in", async () => {
    show();
    fireEvent.click(await screen.findByTestId("sign-in"));
    expect(screen.getByText("Close sign-in")).toBeTruthy();
    expect(screen.queryByTestId("welcome-back")).toBeNull();
    fireEvent.click(screen.getByText("Close sign-in"));
    expect(screen.getByTestId("welcome")).toBeTruthy();
  });

  it("is the chooser once there is another way in: link, guardians, then the key, without an account", async () => {
    const link = vi.fn();
    const guardians = vi.fn();
    // Given out of order: the board's order is kept.
    show({
      otherWaysIn: [
        { way: "guardians", onOpen: guardians },
        { way: "link", onOpen: link },
      ],
    });
    fireEvent.click(await screen.findByTestId("sign-in"));
    const chooser = screen.getByTestId("welcome-back");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Welcome back");
    expect(within(chooser).getByText("Choose how to get your profile onto this computer.")).toBeTruthy();
    expect([...chooser.querySelectorAll("button.way-in")].map((card) => card.getAttribute("data-testid"))).toEqual([
      "way-link",
      "way-guardians",
      "way-key",
    ]);
    expect(screen.getByTestId("way-link").textContent).toBe(
      "I have my other device hereOne device shows a code and the other scans it. Your chats come along.",
    );
    expect(screen.getByTestId("way-guardians").textContent).toBe(
      "Recover with guardiansThree of the people you chose can bring your profile back.",
    );
    expect(screen.getByTestId("way-key").textContent).toBe(
      "Use my profile keyNo other device at hand? You get your profile, without your earlier chats.",
    );
    expect(chooser.textContent).not.toMatch(/account/i);

    press("way-link");
    press("way-guardians");
    expect(link).toHaveBeenCalledTimes(1);
    expect(guardians).toHaveBeenCalledTimes(1);

    // The key card opens the key form, and its back leads to the chooser, whose back leads to the welcome.
    press("way-key");
    fireEvent.click(screen.getByText("Close sign-in"));
    expect(screen.getByTestId("welcome-back")).toBeTruthy();
    press("onboarding-back");
    expect(screen.getByTestId("welcome")).toBeTruthy();
  });

  it("has only the cards of the ways there are", async () => {
    show({ otherWaysIn: [{ way: "link", onOpen: () => {} }] });
    fireEvent.click(await screen.findByTestId("sign-in"));
    expect(screen.getByTestId("way-link")).toBeTruthy();
    expect(screen.queryByTestId("way-guardians")).toBeNull();
    expect(screen.getByTestId("way-key")).toBeTruthy();
  });

  it("says phone on a phone", async () => {
    newInstall({ phone: fakePhone({ system: "ios" }) });
    show({ otherWaysIn: [{ way: "link", onOpen: () => {} }] });
    fireEvent.click(await screen.findByTestId("sign-in"));
    expect(await screen.findByText("Choose how to get your profile onto this phone.")).toBeTruthy();
  });
});

describe("the form", () => {
  it("opens with an empty name, which suggests nothing and cannot go on", async () => {
    await openEmptyForm();
    expect(field("name").value).toBe("");
    expect(screen.getByTestId<HTMLButtonElement>("continue").disabled).toBe(true);
    expect(backend.calls("createIdentity")).toHaveLength(0);
  });

  it("is the design's: photo, name, the stamps and the way on, without About or the public-profile note", async () => {
    await openEmptyForm();
    const form = screen.getByTestId("create-profile");
    expect(screen.getByRole("heading", { name: "Nice to meet you" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose a photo" })).toBeTruthy();
    expect(screen.getByLabelText("Name")).toBe(field("name"));
    expect(within(form).getByTestId("stamp-picker")).toBeTruthy();
    expect(form.textContent).not.toMatch(/account/i);
    expect(screen.getByRole("button", { name: "That’s me" })).toBe(screen.getByTestId("continue"));
    expect(screen.queryByTestId("about")).toBeNull();
    expect(screen.queryByLabelText("About")).toBeNull();
    expect(screen.queryByTestId("learn-more")).toBeNull();
    expect(form.textContent).not.toContain("are public");
    expect(within(form).getAllByRole("textbox")).toEqual([field("name")]);
  });

  it("has a stamp to choose, which becomes the profile's picture", async () => {
    const drawn = { data: "BAUG", mediaType: "image/jpeg", dim: "512x512" };
    vi.mocked(stampPhoto).mockResolvedValueOnce(drawn as never);
    await openForm();
    press("stamp-burst");
    press("ink-hello");
    expect(screen.getByTestId("stamp-burst").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("stamp-weave").getAttribute("aria-pressed")).toBe("false");
    submit();
    await screen.findByText("Signed in");
    expect(vi.mocked(stampPhoto)).toHaveBeenLastCalledWith({ pattern: "burst", ink: "hello" });
    expect(backend.calls("uploadProfileImage")[0]?.slice(1)).toEqual([drawn.data, drawn.mediaType]);
  });

  it("goes on without the stamp's picture when it cannot be drawn", async () => {
    await openForm();
    submit();
    await screen.findByText("Signed in");
    expect(backend.calls("uploadProfileImage")).toHaveLength(0);
  });

  it("goes on with Return in the name, once there is one", async () => {
    await openEmptyForm();
    fireEvent.keyDown(field("name"), { key: "Enter" });
    expect(backend.calls("createIdentity")).toHaveLength(0);
    type("name", "Ada");
    fireEvent.keyDown(field("name"), { key: "Enter" });
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(backend.calls("createIdentity")).toHaveLength(1);
  });

  it("cannot be sent without a name", async () => {
    await openEmptyForm();
    for (const name of ["", "  ", "\u200B"]) {
      type("name", name);
      expect(screen.getByTestId<HTMLButtonElement>("continue").disabled).toBe(true);
    }
    type("name", "Ada");
    expect(screen.getByTestId<HTMLButtonElement>("continue").disabled).toBe(false);
  });

  it("starts afresh after going back", async () => {
    await openEmptyForm();
    type("name", "Ada");
    press("onboarding-back");
    press("create-account");
    await screen.findByTestId("continue");
    expect(field("name").value).toBe("");
  });

  it("creates the account and opens the chats with it", async () => {
    await openForm();
    type("name", " Ada ");
    const gate = backend.hold("accountSetupReadiness");
    submit();
    await act(() => gate.reached);
    const button = screen.getByTestId("continue");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Finishing setup…");
    expect(field("name").disabled).toBe(true);
    expect(screen.getByTestId<HTMLButtonElement>("onboarding-back").disabled).toBe(true);
    submit();
    gate.release();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(active).toBe((await made())?.label);
    expect(backend.calls("createIdentity")).toHaveLength(1);
    expect(backend.signUpJournal.text).toBeNull();
  });

  it("adds a profile beside another", async () => {
    const other = "1".repeat(64);
    backend.setAccounts([fakeAccount(other, "npub1other", "Other")]);
    const onDone = vi.fn();
    const signUp = createSignUp({ backend, photos });
    render(
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={signUp}>
          <App
            accounts={signUp.accounts(backendAccounts(backend))}
            screens={{
              ...appScreens,
              ProfileSelection: () => <p>Choose a profile</p>,
              sections: {
                ...appScreens.sections,
                chats: {
                  List: function List() {
                    active = useSession().activeAccountRef;
                    return <Onboarding addingProfile={{ onClose: () => {}, onDone }} />;
                  },
                },
              },
            }}
          />
        </SignUpProvider>
      </BackendProvider>,
    );
    fireEvent.click(await screen.findByTestId("create-account"));
    await screen.findByTestId("continue");
    type("name", "Alma");
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(active).toBe((await made())?.label);
    expect(active).not.toBe(other);
    expect(screen.queryByText("Choose a profile")).toBeNull();
  });

  it("stops when the runtime closes for the background, and goes on when it is back", async () => {
    await openForm();
    const gate = backend.hold("accountSetupReadiness");
    submit();
    await act(() => gate.reached);
    await act(async () => backend.setRuntimePhase("suspending"));
    await act(async () => gate.release());
    expect(screen.getByTestId("continue").getAttribute("aria-busy")).toBeNull();
    expect(screen.queryByTestId("sign-up-failure")).toBeNull();
    await act(async () => backend.setRuntimePhase("starting"));
    await act(async () => backend.setRuntimePhase("running"));
    submit();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(backend.calls("createIdentity")).toHaveLength(1);
  });
});

describe("a failure", () => {
  it.each([
    ["createIdentity", "Couldn’t finish sign-up", "Couldn’t create your profile. Please try again."],
    [
      "accountSetupReadiness",
      "Couldn’t finish sign-up",
      "Couldn’t finish setting up your profile. Check your connection and try again.",
    ],
    [
      "uploadProfileImage",
      "Couldn’t upload photo",
      "Couldn’t upload your photo. Please try again or choose another photo.",
    ],
    ["publishUserProfile", "Couldn’t finish sign-up", "Couldn’t save your profile details. Please try again."],
  ] as const)("of %s is explained, and Retry goes on", async (name, title, message) => {
    backend.fail(name, failure);
    await openForm();
    await addPhoto();
    submit();
    const dialog = await alert("sign-up-failure");
    expect(dialog.getByRole("heading", { name: title })).toBeTruthy();
    expect(dialog.getByText(message)).toBeTruthy();
    expect(document.body.textContent).not.toContain("secret details");
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Signed in")).toBeTruthy();
  });

  it("of a too large profile offers no retry", async () => {
    backend.fail("createIdentity", { code: "EventTooLarge", artifact: "other", sizeClass: "over4Mib" });
    await openForm();
    submit();
    const dialog = await alert("sign-up-failure");
    expect(dialog.getByText("Your servers refused this update because it's too large.")).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("sign-up-failure")).toBeNull();
  });

  it("is not repeated when the form is opened again, and comes again when it fails again", async () => {
    backend.fail("createIdentity", failure, 2);
    await openForm();
    type("name", "Ada");
    submit();
    fireEvent.click((await alert("sign-up-failure")).getByRole("button", { name: "Close" }));
    press("onboarding-back");
    press("create-account");
    await screen.findByTestId("continue");
    expect(field("name").value).toBe("Ada");
    expect(screen.queryByTestId("sign-up-failure")).toBeNull();
    submit();
    expect(await screen.findByTestId("sign-up-failure")).toBeTruthy();
  });

  it("to save the progress is explained", async () => {
    await openForm();
    backend.signUpJournal.refuses = true;
    submit();
    const dialog = await alert("sign-up-failure");
    expect(dialog.getByText(/Couldn’t save your sign-up progress on this device/)).toBeTruthy();
    expect(backend.calls("createIdentity")).toHaveLength(0);
  });
});

describe("starting over", () => {
  /** The profile is made, and its setup failed. */
  async function failedForm() {
    backend.fail("accountSetupReadiness", failure);
    await openForm();
    expect(screen.queryByTestId("sign-up-more")).toBeNull();
    type("name", "Ada");
    submit();
    fireEvent.click((await alert("sign-up-failure")).getByRole("button", { name: "Close" }));
    press("sign-up-more");
    fireEvent.click(screen.getByRole("menuitem", { name: "Start over" }));
    return alert("start-over-question");
  }

  it("asks first, then removes the account and empties the form", async () => {
    const question = await failedForm();
    expect(question.getByText(/discard your name, photo, and unfinished profile/)).toBeTruthy();
    fireEvent.click(question.getByRole("button", { name: "Cancel" }));
    expect(backend.calls("removeAccountLocally")).toHaveLength(0);
    press("sign-up-more");
    fireEvent.click(screen.getByRole("menuitem", { name: "Start over" }));
    fireEvent.click((await alert("start-over-question")).getByRole("button", { name: "Start over" }));
    await waitFor(() => expect(field("name").value).toBe(""));
    expect(await accounts()).toEqual([]);
  });

  it("that fails is explained, and has to be finished", async () => {
    backend.fail("removeAccountLocally", failure, 2);
    const question = await failedForm();
    fireEvent.click(question.getByRole("button", { name: "Start over" }));
    const first = await alert("sign-up-failure");
    expect(first.getByRole("heading", { name: "Couldn’t restart sign-up" })).toBeTruthy();
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    expect(field("name").disabled).toBe(true);
    expect(screen.getByTestId("continue").textContent).toBe("Start over");
    submit();
    fireEvent.click((await alert("start-over-question")).getByRole("button", { name: "Start over" }));
    fireEvent.click((await alert("sign-up-failure")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(field("name").value).toBe(""));
  });
});

describe("an unfinished sign-up", () => {
  // A key the fake knows, as the account is one of its own.
  const left = fakePeople[0] ?? { accountIdHex: "", npub: "" };

  it("is shown when the app starts, with what was entered", async () => {
    backend.setAccounts([fakeAccount(left.accountIdHex, left.npub, null)]);
    backend.signUpJournal.text = leftJournal(left.accountIdHex);
    show();
    await screen.findByTestId("continue");
    expect(field("name").value).toBe("Ada");
    submit();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(backend.calls("createIdentity")).toHaveLength(0);
  });

  it("is not shown again once it is finished, to add a profile or after the last one is gone", async () => {
    backend.setAccounts([fakeAccount(left.accountIdHex, left.npub, null)]);
    backend.signUpJournal.text = leftJournal(left.accountIdHex);
    const signUp = createSignUp({ backend, photos });
    show({}, signUp);
    await screen.findByTestId("continue");
    submit();
    await screen.findByText("Signed in");
    cleanup();

    show({}, signUp, <Onboarding SignIn={SignIn} addingProfile={{ onClose: () => {}, onDone: () => {} }} />);
    await screen.findByText("Signed in");
    expect(screen.getByTestId("welcome")).toBeTruthy();
    expect(screen.queryByTestId("continue")).toBeNull();
    press("create-account");
    await screen.findByTestId("continue");
    expect(field("name").value).toBe("");
    cleanup();

    backend.setAccounts([]);
    show({ terms: agreements }, signUp);
    expect(await screen.findByTestId("terms")).toBeTruthy();
  });

  it("that cannot be read is tried again or discarded, after asking", async () => {
    backend.signUpJournal.text = "broken";
    show();
    expect(await screen.findByText("Couldn’t restore your unfinished sign-up. Please try again.")).toBeTruthy();
    press("retry");
    await waitFor(() => expect(screen.getByTestId("retry").getAttribute("aria-busy")).toBeNull());
    expect(screen.getByTestId("restoration-failed")).toBeTruthy();

    press("discard-draft");
    const question = await alert("discard-question");
    expect(question.getByText(/All profiles and anything already uploaded or published are kept/)).toBeTruthy();
    fireEvent.click(question.getByRole("button", { name: "Discard draft" }));
    expect(await screen.findByTestId("create-account")).toBeTruthy();
    expect(backend.signUpJournal.text).toBeNull();
  });

  it("says when it could not be discarded", async () => {
    backend.signUpJournal.text = "broken";
    show();
    await screen.findByTestId("restoration-failed");
    backend.signUpJournal.refuses = true;
    press("discard-draft");
    fireEvent.click((await alert("discard-question")).getByRole("button", { name: "Discard draft" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Couldn’t save your sign-up progress on this device."),
    );
  });
});

describe("the photo", () => {
  it("is cropped, shown, published, and the focus stays at its button", async () => {
    await openForm();
    choosePhoto();
    const image = await screen.findByTestId("crop-image");
    expect(screen.getByRole("dialog", { name: "Crop image" })).toBeTruthy();
    expect(image.getAttribute("src")).toBe("blob:a");
    press("crop-done");
    await waitFor(() => expect(screen.queryByTestId("crop")).toBeNull());
    expect(document.querySelector(".ui-avatar img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AQID");
    // Effects, which run after the editor is gone from the page.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change photo" })));
    await waitFor(() => expect(released).toHaveBeenCalled());
    submit();
    await screen.findByText("Signed in");
    expect(backend.calls("uploadProfileImage")[0]?.slice(1)).toEqual([cropped.data, cropped.mediaType]);
    expect(backend.calls("publishUserProfile").at(-1)?.[1].picture).toBe("https://pictures.example/uploaded.jpg");
  });

  it("is zoomed and moved with the keyboard and the pointer", async () => {
    await openForm();
    choosePhoto();
    const canvas = await screen.findByTestId("crop-canvas");
    // jsdom leaves out a second 0.
    const at = () => /translate\((-?\d+)px(?:, (-?\d+)px)?\)$/.exec(screen.getByTestId("crop-image").style.transform)?.slice(1);
    fireEvent.keyDown(canvas, { key: "ArrowLeft" });
    expect(at()).toEqual(["-10", undefined]);
    fireEvent.change(screen.getByRole("slider", { name: "Zoom" }), { target: { value: "2" } });
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("200 %");
    expect(at()).toEqual(["-20", undefined]);
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 5, clientY: 7 });
    expect(at()).toEqual(["-15", "7"]);
    // A second finger twice as far away.
    fireEvent.pointerDown(canvas, { pointerId: 2, clientX: 105, clientY: 7 });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 205, clientY: 7 });
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("400 %");
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 2 });
    fireEvent.keyDown(canvas, { key: "-" });
    fireEvent.wheel(canvas, { deltaY: 100_000 });
    expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("100 %");
    press("crop-done");
    await waitFor(() => expect(photos.crop).toHaveBeenCalled());
    expect(photos.crop.mock.calls[0]?.[1]).toMatchObject({ zoom: 1 });
  });

  it("is not taken when the editor is closed", async () => {
    await openForm();
    choosePhoto();
    await screen.findByTestId("crop");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("crop")).toBeNull();
    expect(photos.crop).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Choose a photo" })).toBeTruthy();
  });

  it("can be changed and removed", async () => {
    await openForm();
    await addPhoto();
    fireEvent.click(screen.getByRole("button", { name: "Change photo" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Choose a photo", "Remove photo"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove photo" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose a photo" })));
    submit();
    await screen.findByText("Signed in");
    expect(backend.calls("uploadProfileImage")).toHaveLength(0);
  });

  it("is taken with the front camera on a phone, chosen, or removed (#1012)", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: coarse"), media: query }));
    try {
      await openForm();
      fireEvent.click(screen.getByRole("button", { name: "Choose a photo" }));
      expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Take photo", "Choose a photo"]);
      const clicked = vi.spyOn(HTMLInputElement.prototype, "click");
      fireEvent.click(screen.getByRole("menuitem", { name: "Take photo" }));
      const camera = field("photo-camera");
      expect(clicked.mock.contexts).toEqual([camera]);
      expect(camera.getAttribute("capture")).toBe("user");
      fireEvent.change(camera, { target: { files: [new File(["x"], "camera.jpg", { type: "image/jpeg" })] } });
      fireEvent.click(await screen.findByTestId("crop-done"));
      await waitFor(() => expect(screen.queryByTestId("crop")).toBeNull());
      expect(opened).toEqual(["camera.jpg"]);
      fireEvent.click(screen.getByRole("button", { name: "Change photo" }));
      expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
        "Take photo", "Choose a photo", "Remove photo",
      ]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Choose a photo" }));
      expect(clicked.mock.contexts.at(-1)).toBe(field("photo-file"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("has no camera row on a computer", async () => {
    await openForm();
    expect(screen.queryByTestId("photo-camera")).toBeNull();
    const clicked = vi.spyOn(HTMLInputElement.prototype, "click");
    fireEvent.click(screen.getByRole("button", { name: "Choose a photo" }));
    expect(clicked.mock.contexts).toEqual([field("photo-file")]);
  });

  it.each([
    ["tooLarge", "This image is too large. Choose an image smaller than 25 MB."],
    ["unsupported", "We couldn’t read this image. Choose another image."],
  ] as const)("that is %s is refused", async (failure, message) => {
    photos.open.mockRejectedValue(new PhotoError(failure));
    await openForm();
    choosePhoto();
    const dialog = await alert("photo-failure");
    expect(dialog.getByRole("heading", { name: "Couldn’t add photo" })).toBeTruthy();
    expect(dialog.getByText(message)).toBeTruthy();
    const pick = vi.spyOn(HTMLInputElement.prototype, "click");
    fireEvent.click(dialog.getByRole("button", { name: "Choose another photo" }));
    expect(pick).toHaveBeenCalled();
  });

  it("that could not be opened or prepared is tried again", async () => {
    photos.open.mockRejectedValueOnce(new Error("busy"));
    photos.crop.mockRejectedValueOnce(new Error("busy"));
    await openForm();
    choosePhoto();
    fireEvent.click((await alert("photo-failure")).getByRole("button", { name: "Retry" }));
    fireEvent.click(await screen.findByTestId("crop-done"));
    const dialog = await alert("photo-failure");
    expect(dialog.getByText("We couldn’t prepare this photo. Try again.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Change photo" })).toBeTruthy();
    expect(opened).toEqual(["a.png"]);
  });

  it("that cannot be kept, or removed, is explained", async () => {
    backend.fail("publishUserProfile", failure);
    await openForm();
    await addPhoto();
    submit();
    fireEvent.click((await alert("sign-up-failure")).getByRole("button", { name: "Close" }));
    backend.signUpJournal.refuses = true;
    choosePhoto();
    fireEvent.click(await screen.findByTestId("crop-done"));
    const dialog = await alert("photo-failure");
    expect(dialog.getByText("Couldn’t save this photo on your device. Free up some space and try again.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Change photo" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove photo" }));
    const removal = await alert("photo-failure");
    expect(removal.getByRole("heading", { name: "Couldn’t remove photo" })).toBeTruthy();
    backend.signUpJournal.refuses = false;
    fireEvent.click(removal.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Choose a photo" })).toBeTruthy();
  });
});

// UI spec P0, card 9 (board 7.2.2): an invite link opened before there is a profile.
describe("the welcome of an invite link", () => {
  const invite = { npub: fakePeople[1]?.npub ?? "", token: "Ab-_0123456789abcdefgh" };
  /** The sign-up holds the invite, as OpenedLinks has it do, or an earlier run left it. */
  const keepInvite = () => backend.commands.sendSignUp({ type: "holdInvite", invite });

  it("replaces Welcome: the inviter, one name field, Add a photo, Continue and I already have a profile", async () => {
    await keepInvite();
    show();
    const welcome = await screen.findByTestId("invited-welcome");
    expect(screen.queryByTestId("welcome")).toBeNull();
    expect(screen.queryByText("Nice to meet you")).toBeNull();
    expect(screen.queryByTestId("onboarding-back")).toBeNull();
    expect(within(welcome).getAllByRole("textbox")).toHaveLength(1);
    expect(within(welcome).getByTestId("invited-photo").textContent).toContain("Add a photo");
    expect(within(welcome).getByTestId("continue").textContent).toBe("Continue");
    expect(within(welcome).getByTestId("invited-sign-in").textContent).toBe("I already have a profile");
  });

  it("names the inviter as the device or the relays know them, before there is an account", async () => {
    await keepInvite();
    show();
    await waitFor(() => expect(screen.getByTestId("invited-title").textContent).toBe("Bo Marsh invited you"));
    expect(screen.getByTestId("invited-header").textContent).toContain(
      "Add your name and you are in. Bo is waiting in your first chat.",
    );
    expect(backend.calls("personProfile").map(([ref]) => ref)).toContain(invite.npub);
    await waitFor(() => expect(backend.calls("refreshProfile").map(([ref]) => ref)).toContain(invite.npub));
  });

  it("calls them Someone until they are known", async () => {
    await keepInvite();
    backend.hold("personProfile");
    show();
    expect((await screen.findByTestId("invited-title")).textContent).toBe("Someone invited you");
  });

  it("goes to signing in, and back to it", async () => {
    await keepInvite();
    show();
    fireEvent.click(await screen.findByTestId("invited-sign-in"));
    fireEvent.click(screen.getByText("Close sign-in"));
    expect(await screen.findByTestId("invited-welcome")).toBeTruthy();
  });

  it("makes the profile with the name, as the ordinary form does", async () => {
    await keepInvite();
    show();
    await screen.findByTestId("invited-welcome");
    type("name", "Nora");
    submit();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(await accounts()).toHaveLength(1);
  });

  it("comes after terms that are still to be agreed to", async () => {
    await keepInvite();
    show({ terms: agreements });
    fireEvent.click(await screen.findByTestId("agree"));
    expect(await screen.findByTestId("invited-welcome")).toBeTruthy();
  });

  it("is not there without an invite", async () => {
    show();
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    expect(screen.queryByTestId("invited-welcome")).toBeNull();
  });
});

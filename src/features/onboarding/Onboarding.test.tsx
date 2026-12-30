// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { useSession } from "../../app/context";
import { appScreens, type Screens } from "../../app/screens";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { SignUpProvider } from "./context";
import { createFakeIdentityService, fakeAccount, type FakeIdentityService } from "./fakeService";
import { Onboarding, type OnboardingProps } from "./Onboarding";
import { type CropSource, PhotoError, type PhotoTools } from "./photo";
import { createSignUp } from "./signUp";
import { stampPhoto } from "./stampPhoto";
import { createSignUpDraftStore, draftKey, newDraft } from "./signUpDraft";
import { deviceSettings } from "../../backend/deviceSettings";

// jsdom loads no pictures, so no stamp can be drawn; who signs up goes on without one. The browser tests draw them.
vi.mock("./stampPhoto", () => ({
  suggestedStamp: () => ({ pattern: "weave", ink: "leaf" }),
  stampPhoto: vi.fn(async () => Promise.reject(new Error("no pictures here"))),
}));

let service: FakeIdentityService;
let backend: FakeBackend;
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

function show(props: OnboardingProps = {}, signUp = createSignUp({ service, photos }), chats: ReactNode = null) {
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
          <App screens={screens} accounts={signUp.accounts(service.source)} />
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
  service = createFakeIdentityService();
  backend = createFakeBackend();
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
    backend = createFakeBackend({}, { phone: fakePhone({ system: "ios" }) });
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
    expect(service.count("createIdentity")).toBe(0);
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
    expect(service.calls.find(({ name }) => name === "uploadPhoto")?.args[1]).toEqual(drawn);
  });

  it("goes on without the stamp's picture when it cannot be drawn", async () => {
    await openForm();
    submit();
    await screen.findByText("Signed in");
    expect(service.count("uploadPhoto")).toBe(0);
  });

  it("goes on with Return in the name, once there is one", async () => {
    await openEmptyForm();
    fireEvent.keyDown(field("name"), { key: "Enter" });
    expect(service.count("createIdentity")).toBe(0);
    type("name", "Ada");
    fireEvent.keyDown(field("name"), { key: "Enter" });
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(service.count("createIdentity")).toBe(1);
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
    const gate = service.hold("readiness");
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
    expect(active).toBe(service.accounts[0]?.accountRef);
    expect(service.count("createIdentity")).toBe(1);
    expect(localStorage.getItem(draftKey)).toBeNull();
  });

  it("adds a profile beside another", async () => {
    service.accounts = [fakeAccount("other")];
    const onDone = vi.fn();
    const signUp = createSignUp({ service, photos });
    render(
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={signUp}>
          <App
            accounts={signUp.accounts(service.source)}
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
    expect(active).toBe(service.accounts[1]?.accountRef);
    expect(screen.queryByText("Choose a profile")).toBeNull();
  });

  it("stops when the runtime closes for the background, and goes on when it is back", async () => {
    await openForm();
    const gate = service.hold("readiness");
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
    expect(service.count("createIdentity")).toBe(1);
  });
});

describe("a failure", () => {
  it.each([
    ["createIdentity", "Couldn’t finish sign-up", "Couldn’t create your profile. Please try again."],
    [
      "readiness",
      "Couldn’t finish sign-up",
      "Couldn’t finish setting up your profile. Check your connection and try again.",
    ],
    ["uploadPhoto", "Couldn’t upload photo", "Couldn’t upload your photo. Please try again or choose another photo."],
    ["publishProfile", "Couldn’t finish sign-up", "Couldn’t save your profile details. Please try again."],
  ] as const)("of %s is explained, and Retry goes on", async (name, title, message) => {
    service.fail(name, { error: new Error("secret details") });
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
    service.fail("createIdentity", { error: { code: "EventTooLarge", artifact: "other", sizeClass: "over4Mib" } });
    await openForm();
    submit();
    const dialog = await alert("sign-up-failure");
    expect(dialog.getByText("Your servers refused this update because it's too large.")).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("sign-up-failure")).toBeNull();
  });

  it("is not repeated when the form is opened again, and comes again when it fails again", async () => {
    service.fail("createIdentity", { times: 2 });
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
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    submit();
    const dialog = await alert("sign-up-failure");
    expect(dialog.getByText(/Couldn’t save your sign-up progress on this device/)).toBeTruthy();
    expect(service.count("createIdentity")).toBe(0);
  });
});

describe("starting over", () => {
  async function failedForm() {
    service.fail("publishProfile");
    service.keepsInitialProfile = false;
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
    expect(service.count("removeAccount")).toBe(0);
    press("sign-up-more");
    fireEvent.click(screen.getByRole("menuitem", { name: "Start over" }));
    fireEvent.click((await alert("start-over-question")).getByRole("button", { name: "Start over" }));
    await waitFor(() => expect(field("name").value).toBe(""));
    expect(service.accounts).toEqual([]);
  });

  it("that fails is explained, and has to be finished", async () => {
    service.fail("removeAccount", { times: 2 });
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
  it("is shown when the app starts, with what was entered", async () => {
    service.accounts = [fakeAccount("aa")];
    createSignUpDraftStore().save({ ...newDraft(), stage: "setup", accountRef: "aa", accountIdHex: "aa", displayName: "Ada" });
    show();
    await screen.findByTestId("continue");
    expect(field("name").value).toBe("Ada");
    submit();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(service.count("createIdentity")).toBe(0);
  });

  it("is not shown again once it is finished, to add a profile or after the last one is gone", async () => {
    service.accounts = [fakeAccount("aa")];
    createSignUpDraftStore().save({ ...newDraft(), stage: "setup", accountRef: "aa", accountIdHex: "aa", displayName: "Ada" });
    const signUp = createSignUp({ service, photos });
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

    service.accounts = [];
    show({ terms: agreements }, signUp);
    expect(await screen.findByTestId("terms")).toBeTruthy();
  });

  it("that cannot be read is tried again or discarded, after asking", async () => {
    localStorage.setItem(draftKey, "broken");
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
    expect(localStorage.getItem(draftKey)).toBeNull();
  });

  it("says when it could not be discarded", async () => {
    localStorage.setItem(draftKey, "broken");
    show();
    await screen.findByTestId("restoration-failed");
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("refused");
    });
    press("discard-draft");
    fireEvent.click((await alert("discard-question")).getByRole("button", { name: "Discard draft" }));
    expect(screen.getByRole("alert").textContent).toContain("Couldn’t save your sign-up progress on this device.");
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
    expect(service.calls.find(({ name }) => name === "uploadPhoto")?.args[1]).toEqual(cropped);
    expect(service.profiles.get(active ?? "")?.picture).toBe("https://example.com/avatar.jpg");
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
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose a photo" }));
    submit();
    await screen.findByText("Signed in");
    expect(service.count("uploadPhoto")).toBe(0);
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
    service.fail("publishProfile");
    service.keepsInitialProfile = false;
    await openForm();
    await addPhoto();
    submit();
    fireEvent.click((await alert("sign-up-failure")).getByRole("button", { name: "Close" }));
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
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
    refuse.mockRestore();
    fireEvent.click(removal.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Choose a photo" })).toBeTruthy();
  });
});

// UI spec P0, card 9 (board 7.2.2): an invite link opened before there is a profile.
describe("the welcome of an invite link", () => {
  const invite = { npub: fakePeople[1]?.npub ?? "", token: "Ab-_0123456789abcdefgh" };
  /** The draft with the invite, as OpenedLinks writes it, or an earlier run left it. */
  const keepInvite = () => createSignUpDraftStore().save(newDraft(invite));

  it("replaces Welcome: the inviter, one name field, Add a photo, Continue and I already have a profile", async () => {
    keepInvite();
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
    keepInvite();
    show();
    await waitFor(() => expect(screen.getByTestId("invited-title").textContent).toBe("Bo Marsh invited you"));
    expect(screen.getByTestId("invited-header").textContent).toContain(
      "Add your name and you are in. Bo is waiting in your first chat.",
    );
    expect(backend.calls("personProfile").map(([ref]) => ref)).toContain(invite.npub);
    await waitFor(() => expect(backend.calls("refreshProfile").map(([ref]) => ref)).toContain(invite.npub));
  });

  it("calls them Someone until they are known", async () => {
    keepInvite();
    backend.hold("personProfile");
    show();
    expect((await screen.findByTestId("invited-title")).textContent).toBe("Someone invited you");
  });

  it("goes to signing in, and back to it", async () => {
    keepInvite();
    show();
    fireEvent.click(await screen.findByTestId("invited-sign-in"));
    fireEvent.click(screen.getByText("Close sign-in"));
    expect(await screen.findByTestId("invited-welcome")).toBeTruthy();
  });

  it("makes the profile with the name, as the ordinary form does", async () => {
    keepInvite();
    show();
    await screen.findByTestId("invited-welcome");
    type("name", "Nora");
    submit();
    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(service.accounts).toHaveLength(1);
  });

  it("comes after terms that are still to be agreed to", async () => {
    keepInvite();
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

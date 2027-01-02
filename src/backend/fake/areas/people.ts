// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift
import type {
  AvatarAsset,
  CachedIdentity,
  ChannelId,
  CommandResult,
  FollowAvailabilityRefreshStatus,
  FollowState,
  GroupsWithPerson,
  KnownPerson,
  MemberRef,
  Nip05Verification,
  OpenCommandResult,
  OpenError,
  PeoplePicker,
  PersonProfile,
  RecipientResolution,
  SharedGroup,
  UserProfile,
  UserSearchResult,
  UserSearchState,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { checkProfile, profileAddress, profileDraft } from "../profileForm";
import { type OpenPicker, openPicker, type PickerPorts } from "../peoplePicker";
import { multilineText } from "../../../features/onboarding/sanitize";
import { WINDOW_IN_FLIGHT } from "../subscriptions";
import { fakePeople } from "../fixtures";
import { chatMembers, seedProfiles } from "../people";
import { npubOf } from "../../../features/conversation/messages/bech32";
import { personName } from "../../../features/chats/text";

const invalidIdentity = fail({ code: "InvalidIdentity", details: "invalid Nostr public key" });
const same = (a: PersonProfile, b: PersonProfile) => JSON.stringify(a) === JSON.stringify(b);
const refused = (error: OpenError): { status: "error"; error: OpenError } => ({ status: "error", error });
const idle: FollowAvailabilityRefreshStatus = {
  operationId: null,
  phase: "idle",
  total: 0,
  completed: 0,
  ready: 0,
  unknown: 0,
  notFound: 0,
  failed: 0,
  truncated: false,
};

/** One line of at most 80 characters, or no name: the core makes it safe besides (pc-rules' text.rs). */
export function nameGiven(names: FakeContext["kept"]["names"], owner: string, contact: string, raw: string) {
  const name = raw.split(/\s+/u).filter(Boolean).join(" ").slice(0, 80);
  const given = names.get(owner) ?? new Map<string, string>();
  if (name === "") given.delete(contact);
  else given.set(contact, name);
  if (given.size > 0) names.set(owner, given);
  else names.delete(owner);
}

export const people = (({ accounts, runtime, subscriptions, kept, commands }: FakeContext) => {
  const profiles = seedProfiles();
  const follows = new Map<string, Set<string>>();
  const refreshes = new Map<string, FollowAvailabilityRefreshStatus>();
  const searches = new Map<string, { accountIdHex: string; state: UserSearchState }>();
  const pickers = new Map<string, OpenPicker>();

  const followsOf = (accountIdHex: string) => {
    const known = follows.get(accountIdHex) ?? new Set<string>();
    follows.set(accountIdHex, known);
    return known;
  };

  /** The people of the account's chats, the latest first, as `knownPeople` answers. */
  function knownOf(accountIdHex: string): KnownPerson[] {
    const known = new Map<string, KnownPerson>();
    for (const chat of chatMembers(accountIdHex)) {
      for (const id of chat.memberIds) {
        const person = findPerson(id);
        if (id === accountIdHex || !person) continue;
        const profile = profiles.get(id) ?? null;
        const row = known.get(id) ?? {
          accountIdHex: id,
          npub: person.npub,
          lastActivityAt: chat.at,
          directChatGroupIdHex: null,
          sharedChatCount: 0,
          displayName: nameOf(id),
          profile,
          pictureUrl: pictureUrl(profile),
        };
        row.sharedChatCount += 1;
        if (chat.member && chat.name === null) row.directChatGroupIdHex ??= chat.groupIdHex;
        known.set(id, row);
      }
    }
    return [...known.values()];
  }

  /** `userAction`: it brings a suspended runtime back in Rust, so it works then. */
  function whileOpen<Data>(userAction: boolean, work: () => OpenCommandResult<Data>): OpenCommandResult<Data> {
    const { phase } = runtime.state();
    const open = phase === "running" || (userAction && phase === "suspended");
    return open ? work() : refused({ code: "runtimeUnavailable" });
  }

  function inScope<Data>(
    scopeId: string,
    userAction: boolean,
    work: (accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    return whileOpen(userAction, () => {
      const accountIdHex = subscriptions.accountOf(scopeId);
      return accountIdHex === undefined ? refused({ code: "scopeClosed" }) : work(accountIdHex);
    });
  }

  // As the core's `shown_name` (core/crates/domain/src/chats/people/types.rs): made safe, and a key names nobody.
  const usable = (raw: string | null | undefined) => {
    const name = personName(raw);
    return name !== null && !/^[0-9a-f]{64}$/i.test(name) ? name : null;
  };
  const nameOf = (id: string) => usable(profiles.get(id)?.displayName) ?? usable(profiles.get(id)?.name);

  function personProfile({ accountIdHex, npub }: MemberRef): PersonProfile {
    const profile = profiles.get(accountIdHex) ?? null;
    return {
      accountIdHex,
      npub,
      displayName: nameOf(accountIdHex),
      pseudonym: "Quiet Heron",
      profile,
      pictureUrl: pictureUrl(profile),
      website: null,
      address: profileAddress(profile?.nip05 ?? ""),
      about: multilineText(profile?.about ?? ""),
    };
  }

  /** Who is found by a name, an address or a key, as MDK ranks them. The searcher's follows come first. */
  function found(accountIdHex: string, query: string): UserSearchResult[] {
    const needle = query.trim().toLowerCase();
    if (needle === "") return [];
    const rows = fakePeople.flatMap(({ accountIdHex: id, npub }): UserSearchResult[] => {
      const profile = profiles.get(id) ?? null;
      const fields = [
        ["name", profile?.name],
        ["nip05", profile?.nip05],
        ["displayName", profile?.displayName],
        ["about", profile?.about],
        ["npub", npub],
        ["pubkey", id],
      ] as const;
      const [field] = fields.filter(([, text]) => text?.toLowerCase().includes(needle));
      if (!field || id === accountIdHex) return [];
      const text = field[1]?.toLowerCase() ?? "";
      return [
        {
          accountIdHex: id,
          npub,
          radius: 1,
          isFollowedBySearcher: followsOf(accountIdHex).has(id),
          matchedField: field[0],
          matchQuality: text === needle ? "exact" : text.startsWith(needle) ? "prefix" : "contains",
          profile,
          displayName: nameOf(id),
          pictureUrl: pictureUrl(profile),
        },
      ];
    });
    return inOrder(rows);
  }

  const status = (accountIdHex: string) => refreshes.get(accountIdHex) ?? idle;

  /** What the core's picker asks (core/crates/domain/src/api/people.rs `PickerEffects`), through the commands. */
  function pickerPorts(scopeId: string, owner: string): PickerPorts {
    const answered = async <T>(call: () => Promise<OpenCommandResult<T>>) => {
      const answer = await call().catch(() => null);
      return answer?.status === "ok" ? answer.data : null;
    };
    return {
      contacts: async () => {
        const answer = await commands().contacts(scopeId);
        return answer.status === "ok" ? answer.data : { error: answer.error };
      },
      async search(query, show, over) {
        const channel = subscriptions.channel<UserSearchState>((message) => {
          if (message.type !== "update") return over(message.type === "failed");
          subscriptions.acknowledge(message.subId);
          show(message.data);
        });
        const opened = await commands()
          .openUserSearch(scopeId, query, channel)
          .catch(() => null);
        if (opened?.status !== "ok") {
          over(true);
          return () => {};
        }
        show(opened.data.snapshot);
        return () => subscriptions.close(opened.data.subId);
      },
      resolve: async (text) => {
        const answer = await commands()
          .resolveRecipient(text)
          .catch(() => null);
        return answer?.status === "ok" ? answer.data : { type: "failed" };
      },
      person: (id, fetch) => answered(() => (fetch ? commands().refreshProfile(id) : commands().personProfile(id))),
      nicknames: () => new Map([...(kept.names.get(owner) ?? [])].filter(([contact]) => !ownIds().includes(contact))),
      renamed(tell) {
        const heard = (changed: string) => changed === owner && tell();
        kept.namesChanged.push(heard);
        return () => kept.namesChanged.splice(kept.namesChanged.indexOf(heard), 1);
      },
    };
  }

  function changeFollow(scopeId: string, memberRef: string, following: boolean): OpenCommandResult<string[]> {
    const person = findPerson(memberRef);
    if (!person) return invalidIdentity;
    return inScope(scopeId, true, (accountIdHex) => {
      const list = followsOf(accountIdHex);
      if (following) list.add(person.accountIdHex);
      else list.delete(person.accountIdHex);
      return ok([...list].sort());
    });
  }

  const ownIds = () => accounts.list().accounts.map(({ accountIdHex }) => accountIdHex.toLowerCase());
  /** As the core (chats/people/nicknames.rs): every name, without those for this device's own accounts. */
  const nicknameBook = () => {
    const shown = [...kept.names].map(([owner, names]) => [owner, [...names].filter(([contact]) => !ownIds().includes(contact))] as const);
    return Object.fromEntries(shown.filter(([, names]) => names.length > 0).map(([owner, names]) => [owner, Object.fromEntries(names)]));
  };

  /** As the core's keys (chats/people/originals.rs): an account's id or `group:` and a group's, never anything else. */
  const pictureKey = (key: string) => (/^(group:)?[0-9a-f]{1,128}$/i.test(key) ? key.toLowerCase() : null);

  return {
    keepOriginalPicture: async (key, picture) => {
      const name = pictureKey(key);
      if (name) kept.originals.set(name, { ...picture, src: picture.src ?? null });
      return name !== null;
    },
    originalPicture: async (key) => kept.originals.get(pictureKey(key) ?? "") ?? null,
    originalPicturePublished: async (key, src) => {
      const picture = kept.originals.get(pictureKey(key) ?? "");
      if (picture?.pending) Object.assign(picture, { src, pending: false });
    },
    forgetOriginalPicture: async (key) => void kept.originals.delete(pictureKey(key) ?? ""),

    nicknames: async () => nicknameBook(),
    setNickname: async (accountIdHex, contactIdHex, name) => {
      const [owner, contact] = [accountIdHex.trim().toLowerCase(), contactIdHex.trim().toLowerCase()];
      if (!ownIds().includes(contact)) nameGiven(kept.names, owner, contact, name);
      for (const tell of kept.namesChanged) tell(owner);
      return { status: "ok", data: nicknameBook() };
    },

    normalizeMemberRef: async (memberRef: string) => {
      const known = findPerson(memberRef);
      return known ? ok(known) : invalidIdentity;
    },

    resolveRecipient: async (text: string): Promise<CommandResult<RecipientResolution>> => {
      const known = findPerson(text);
      if (known) return ok({ type: "resolved", member: known, queriedNip05: null });
      const address = profileAddress(text);
      if (!address) return ok({ type: "none" });
      const [id] = [...profiles].find(([, { nip05 }]) => nip05 === address) ?? [];
      const member = id === undefined ? undefined : findPerson(id);
      return ok(member ? { type: "resolved", member, queriedNip05: address } : { type: "noProfile" });
    },

    verifyNip05: async (declaredAddress: string, memberRef: string): Promise<CommandResult<Nip05Verification>> => {
      const person = findPerson(memberRef);
      if (!person) return invalidIdentity;
      const address = profileAddress(declaredAddress);
      const known = address !== null && profiles.get(person.accountIdHex)?.nip05 === address;
      return ok(known ? "verified" : "mismatch");
    },

    openUserSearch: async (scopeId: string, query: string, channel: ChannelId) => {
      if (isSecret(query)) return invalidIdentity;
      return inScope(scopeId, false, (accountIdHex) => {
        const snapshot: UserSearchState = { results: [], isSearching: true, isIncomplete: false, didFail: false };
        const opened = subscriptions.openSubscription(scopeId, channel, snapshot, WINDOW_IN_FLIGHT);
        if (opened.status === "ok") {
          const { subId } = opened.data;
          searches.set(subId, { accountIdHex, state: snapshot });
          setTimeout(() => {
            const state = { ...snapshot, results: found(accountIdHex, query), isSearching: false };
            searches.set(subId, { accountIdHex, state });
            subscriptions.sendUpdate(subId, { latest: () => state });
          });
        }
        return opened;
      });
    },

    /** As the core's `open_people_picker`: the account's people read once, then for each text a search or a lookup. */
    async openPeoplePicker(scopeId: string, text: string, excluded: string[], channel: ChannelId) {
      const owner = subscriptions.accountOf(scopeId);
      if (owner === undefined) return refused({ code: "scopeClosed" });
      // What it said before it was open goes out once it is.
      const open = { subId: null as string | null, early: null as PeoplePicker | null };
      const show = (picker: PeoplePicker) => {
        if (open.subId === null) open.early = picker;
        else subscriptions.sendUpdate(open.subId, { latest: () => picker });
      };
      const picker = await openPicker(pickerPorts(scopeId, owner), text, excluded, show);
      const opened = subscriptions.openSubscription(scopeId, channel, picker.first, 1, () => {
        if (open.subId !== null) pickers.delete(open.subId);
        picker.close();
      });
      if (opened.status !== "ok") {
        picker.close();
        return opened;
      }
      open.subId = opened.data.subId;
      pickers.set(open.subId, picker);
      if (open.early !== null) show(open.early);
      return opened;
    },

    typeIntoPeoplePicker: async (subId: string, text: string) => {
      pickers.get(subId)?.typed(text);
      return pickers.has(subId);
    },

    setUserSearchFollowStatus: async (subId: string, accountIdHex: string, isFollowing: boolean) => {
      const search = searches.get(subId);
      if (!search) return;
      const results = search.state.results.map((row) =>
        row.accountIdHex === accountIdHex.toLowerCase() ? { ...row, isFollowedBySearcher: isFollowing } : row,
      );
      search.state = { ...search.state, results: inOrder(results) };
      const latest = search.state;
      subscriptions.sendUpdate(subId, { latest: () => latest });
    },

    searchCachedUsers: async (scopeId: string, query: string, limit: number) => {
      if (isSecret(query)) return invalidIdentity;
      return inScope(scopeId, false, (accountIdHex) => ok(found(accountIdHex, query).slice(0, limit)));
    },

    knownPeople: async (scopeId: string) => inScope(scopeId, false, (accountIdHex) => ok(knownOf(accountIdHex))),

    // As core/crates/domain/src/chats/people/directory.rs `contacts`: those followed first, of the chats as they are and
    // then the others by name, the nameless last; then the rest of the chats.
    contacts: async (scopeId: string) =>
      inScope(scopeId, false, (accountIdHex) => {
        const followed = followsOf(accountIdHex);
        const known = knownOf(accountIdHex);
        const inChats = new Set(known.map((person) => person.accountIdHex));
        const others = [...followed]
          .filter((id) => /^[0-9a-f]{64}$/.test(id) && !inChats.has(id))
          .map((id): KnownPerson => {
            const profile = profiles.get(id) ?? null;
            const [npub, displayName] = [npubOf(id), nameOf(id)];
            return { accountIdHex: id, npub, lastActivityAt: 0, directChatGroupIdHex: null, sharedChatCount: 0, displayName, profile, pictureUrl: pictureUrl(profile) };
          })
          .sort((a, b) => {
            const [first, second] = [a.displayName?.toLowerCase(), b.displayName?.toLowerCase()];
            if (first !== undefined && second !== undefined && first !== second) return first < second ? -1 : 1;
            if (first !== second) return first === undefined ? 1 : -1;
            return a.accountIdHex < b.accountIdHex ? -1 : 1;
          });
        const isFollowed = (person: KnownPerson) => followed.has(person.accountIdHex);
        const contact = (isIt: boolean) => (person: KnownPerson) => ({ person, followed: isIt });
        const first = [...known.filter(isFollowed), ...others].map(contact(true));
        return ok([...first, ...known.filter((person) => !isFollowed(person)).map(contact(false))]);
      }),

    groupsWithPerson: async (scopeId: string, memberRef: string): Promise<OpenCommandResult<GroupsWithPerson>> => {
      const person = findPerson(memberRef);
      if (!person) return invalidIdentity;
      return inScope(scopeId, false, (accountIdHex) => {
        const id = person.accountIdHex;
        const answer: GroupsWithPerson = { shared: [], addable: [], conversations: [], directChatGroupIdHex: null };
        if (id === accountIdHex) return ok(answer);
        for (const chat of chatMembers(accountIdHex).filter(({ member }) => member)) {
          const isDirectMessage = chat.name === null;
          const group: SharedGroup = {
            groupIdHex: chat.groupIdHex,
            title: chat.title,
            avatarUrl: null,
            imageHashHex: null,
            memberCount: chat.memberIds.length,
            isDirectMessage,
          };
          const both = chat.memberIds.includes(id);
          if (both && !chat.invited) answer.shared.push(group);
          if (!both && !chat.invited && !isDirectMessage) answer.addable.push(group);
          if (both && chat.memberIds.length === 2) {
            answer.conversations.push({
              groupIdHex: chat.groupIdHex,
              name: chat.name,
              avatarUrl: null,
              imageHashHex: null,
              isArchived: chat.archived,
              lastActivityAt: chat.at,
              pendingConfirmation: chat.invited,
            });
            if (isDirectMessage) answer.directChatGroupIdHex ??= chat.groupIdHex;
          }
        }
        return ok(answer);
      });
    },

    personProfile: async (memberRef: string): Promise<OpenCommandResult<PersonProfile>> => {
      // MDK knows any key; the fake its people and its own accounts, also those made since.
      const own = accounts.find(memberRef);
      const person =
        findPerson(memberRef) ??
        (own && { memberRef: own.accountIdHex, accountIdHex: own.accountIdHex, npub: own.npub ?? own.accountIdHex });
      return person ? whileOpen(false, () => ok(personProfile(person))) : invalidIdentity;
    },

    cachedIdentities: async (accountIdsHex: string[]) => {
      if (accountIdsHex.length > 100) return fail({ code: "InvalidCachedIdentityPage", maxAccounts: 100 });
      return whileOpen(false, () =>
        ok(
          accountIdsHex.map((requestedId): CachedIdentity => {
            const id = findPerson(requestedId)?.accountIdHex ?? null;
            const profile = (id !== null && profiles.get(id)) || null;
            const localLabel = (id !== null && accounts.find(id)?.label) || null;
            const resolvedName = (id !== null && nameOf(id)) || localLabel;
            return { requestedId, accountIdHex: id, profile, localLabel, resolvedName, pictureUrl: pictureUrl(profile) };
          }),
        ),
      );
    },

    refreshProfile: async (memberRef: string): Promise<OpenCommandResult<PersonProfile>> => {
      const person = findPerson(memberRef);
      return person ? whileOpen(false, () => ok(personProfile(person))) : invalidIdentity;
    },

    /** As the core's `open_person`: what is known at once, then what the relays have, once. */
    async openPerson(memberRef: string, channel: ChannelId) {
      const known = await commands().personProfile(memberRef);
      if (known.status !== "ok") return known;
      let open = true;
      const opened = subscriptions.openSubscription(null, channel, known.data, 1, () => (open = false));
      if (opened.status !== "ok") return opened;
      void commands()
        .refreshProfile(memberRef)
        .then(
          (fetched) => {
            if (!open || fetched.status !== "ok" || same(fetched.data, known.data)) return;
            subscriptions.sendUpdate(opened.data.subId, fetched.data);
          },
          () => {},
        );
      return opened;
    },

    /** As the core's `open_people`: each once, in their order; then those without a name fetched one after the other. */
    async openPeople(memberRefs: string[], channel: ChannelId) {
      const people: PersonProfile[] = [];
      for (const memberRef of memberRefs) {
        const known = await commands().personProfile(memberRef);
        if (known.status !== "ok" || people.some((person) => person.accountIdHex === known.data.accountIdHex)) continue;
        people.push(known.data);
      }
      let open = true;
      const opened = subscriptions.openSubscription(null, channel, [...people], 1, () => (open = false));
      if (opened.status !== "ok") return opened;
      void (async () => {
        for (const [at, person] of [...people.entries()]) {
          if (!open) return;
          if (person.displayName !== null) continue;
          const fetched = await commands()
            .refreshProfile(person.accountIdHex)
            .catch(() => null);
          if (!open || fetched?.status !== "ok" || same(fetched.data, person)) continue;
          people[at] = fetched.data;
          subscriptions.sendUpdate(opened.data.subId, [...people]);
        }
      })();
      return opened;
    },

    randomProfilePseudonym: async () => "Quiet Heron",

    profileDraft: async (profile: Partial<UserProfile> | null) => profileDraft(profile),

    checkProfile: async (draft: Parameters<typeof checkProfile>[0]) => checkProfile(draft),

    publishUserProfile: async (accountRef: string, profile: Partial<UserProfile>) =>
      whileOpen(true, () => {
        const account = accounts.find(accountRef);
        if (!account) return fail({ code: "UnknownAccount", accountRef });
        const published: UserProfile = {
          name: profile.name ?? null,
          displayName: profile.displayName ?? null,
          about: profile.about ?? null,
          picture: profile.picture ?? null,
          banner: profile.banner ?? null,
          nip05: profile.nip05 ?? null,
          lud16: profile.lud16 ?? null,
        };
        profiles.set(account.accountIdHex, published);
        return ok(published);
      }),

    uploadProfileImage: async (accountRef: string, data: string, _mediaType: string) => {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) {
        return fail({ code: "InvalidMediaReference", details: "the picture is not base64" });
      }
      return whileOpen(true, () =>
        accounts.find(accountRef)
          ? ok("https://pictures.example/uploaded.jpg")
          : fail({ code: "UnknownAccount", accountRef }),
      );
    },

    isFollowing: async (scopeId: string, memberRef: string): Promise<OpenCommandResult<boolean>> => {
      const person = findPerson(memberRef);
      if (!person) return invalidIdentity;
      return inScope(scopeId, false, (accountIdHex) => ok(followsOf(accountIdHex).has(person.accountIdHex)));
    },

    /** As the core's `follow_state`: one of this device's own accounts is not asked about. */
    async followState(scopeId: string, memberRef: string): Promise<OpenCommandResult<FollowState>> {
      const person = findPerson(memberRef) ?? accounts.find(memberRef);
      if (person && ownIds().includes(person.accountIdHex.toLowerCase())) return ok("own");
      const following = await commands().isFollowing(scopeId, memberRef);
      return following.status === "ok" ? ok(following.data ? "following" : "notFollowing") : following;
    },

    followUser: async (scopeId: string, memberRef: string) => changeFollow(scopeId, memberRef, true),
    unfollowUser: async (scopeId: string, memberRef: string) => changeFollow(scopeId, memberRef, false),

    followAvailabilityPage: async (scopeId: string, after: string | null, limit: number) =>
      inScope(scopeId, false, (accountIdHex) => {
        const checked = status(accountIdHex).phase !== "idle";
        const left = [...followsOf(accountIdHex)].sort().filter((id) => after === null || id > after);
        const page = left.slice(0, Math.min(limit, 100));
        return ok({
          rows: page.map((id) => ({
            accountIdHex: id,
            state: checked ? ("ready" as const) : ("unknown" as const),
            checkedAt: null,
            freshUntil: null,
            keyPackageEventId: null,
            source: checked ? ("network" as const) : ("none" as const),
          })),
          nextCursor: page.length < left.length ? (page.at(-1) ?? null) : null,
        });
      }),

    refreshFollowAvailability: async (scopeId: string) =>
      inScope<FollowAvailabilityRefreshStatus>(scopeId, false, (accountIdHex) => {
        const before = status(accountIdHex);
        if (before.phase !== "idle") return ok({ ...before, phase: "throttled" });
        const total = followsOf(accountIdHex).size;
        const done: FollowAvailabilityRefreshStatus = {
          ...idle,
          operationId: "1",
          phase: "complete",
          total,
          completed: total,
          ready: total,
        };
        refreshes.set(accountIdHex, done);
        return ok(done);
      }),

    followAvailabilityStatus: async (scopeId: string) =>
      inScope(scopeId, false, (accountIdHex) => ok(status(accountIdHex))),

    // A refresh of the fake is over at once.
    cancelFollowAvailability: async (scopeId: string, _operationId: string) => inScope(scopeId, false, () => ok(false)),

    requestAvatarAssets: async (scopeId: string, targets: string[]) => {
      if (targets.length > 16) {
        return fail({ code: "InvalidMediaReference", details: "avatar batch exceeds 16 items" });
      }
      return inScope(scopeId, false, () =>
        ok(
          targets.map(
            (target): AvatarAsset => ({
              target,
              reference: target,
              availability: "ready",
              acquisition: "idle",
              contentRevision: "1",
              byteCount: 100,
            }),
          ),
        ),
      );
    },

    clearAvatarCache: async (scopeId: string) => inScope(scopeId, true, () => ok(null)),
  };
}) satisfies FakeArea;

export function findPerson(memberRef: string): MemberRef | undefined {
  const canonical = canonicalMemberRef(memberRef);
  return fakePeople.find((p) => p.npub === canonical || p.accountIdHex === canonical.toLowerCase());
}

/** As `canonical_member_ref` in core/crates/marmot/src/ids.rs. */
function canonicalMemberRef(memberRef: string): string {
  const [bare = ""] = memberRef
    .trim()
    .replace(/^nostr:/, "")
    .replace(/^marmot:\/\/profile\//, "")
    // The app's own web link (#1114).
    .replace(/^https:\/\/on\.peoples\.chat\//i, "")
    .split(/[?#]/);
  return bare.replace(/^\/+|\/+$/g, "").trim();
}

/** As `public_query` in core/crates/domain/src/api/people.rs. */
const isSecret = (text: string) => /^\s*(nostr:\s*)?nsec/i.test(text);

const pictureUrl = (profile: UserProfile | null) =>
  profile?.picture?.startsWith("https://") ? profile.picture : null;

/** Those followed first; the rest stay as they are. */
const inOrder = (results: UserSearchResult[]) =>
  [...results].sort((a, b) => Number(b.isFollowedBySearcher) - Number(a.isFollowedBySearcher));

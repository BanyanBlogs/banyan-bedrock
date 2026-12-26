import type { BanyanStore, SessionContext } from "./store/types.js";

const DEMO_PASSWORD = "DemoPassword123!";

function anonCtx(): SessionContext {
  return { profileId: null, sessionTokenHash: null };
}

function userCtx(profileId: number): SessionContext {
  return { profileId, sessionTokenHash: null };
}

export async function seedDemoIfEmpty(store: BanyanStore): Promise<void> {
  const boot = await store.actions.bootstrap({}, anonCtx());
  if (boot.totalProfiles > 0) return;

  const users = [
    {
      handle: "maya_lin",
      name: "Maya Lin",
      bio: "Systems engineer & open-web nerd. Collecting good essays, sci-fi paperbacks, and neighborhood coffee spots.",
      location: "Las Vegas, NV",
      theme: "canopy" as const,
      pattern: "canopy" as const,
    },
    {
      handle: "devon_vegas",
      name: "Devon Reyes",
      bio: "Born & raised in the valley. Tacos, desert trails, and late-night diner reviews.",
      location: "Summerlin, NV",
      theme: "clay" as const,
      pattern: "rings" as const,
    },
    {
      handle: "sam_k",
      name: "Sam Kowalski",
      bio: "Film projectionist & synth tinkerer. Always down to talk 70mm prints and ambient records.",
      location: "Portland, OR",
      theme: "dusk" as const,
      pattern: "roots" as const,
    },
    {
      handle: "elena_r",
      name: "Elena Morales",
      bio: "High school physics teacher. Asking weird questions and learning something new every week.",
      location: "Austin, TX",
      theme: "river" as const,
      pattern: "canopy" as const,
    },
    {
      handle: "marcus_t",
      name: "Marcus Tran",
      bio: "Indie game dev & tabletop GM. Currently obsessed with cozy strategy games.",
      location: "Seattle, WA",
      theme: "moss" as const,
      pattern: "rings" as const,
    },
    {
      handle: "priya_v",
      name: "Priya Varma",
      bio: "Journalist & newsletter junkie. Links with sources, always.",
      location: "Chicago, IL",
      theme: "marigold" as const,
      pattern: "plain" as const,
    },
  ];

  const ids: Record<string, number> = {};
  for (const u of users) {
    const { profile } = await store.actions.saveProfile(
      {
        handle: u.handle,
        name: u.name,
        contact: `${u.handle}@example.com`,
        password: DEMO_PASSWORD,
        bio: u.bio,
        location: u.location,
        theme: u.theme,
        pattern: u.pattern,
        hideFromSearch: false,
      },
      anonCtx(),
    );
    ids[u.handle] = profile.id;
  }

  const memberships: Record<string, string[]> = {
    maya_lin: ["banyanboards", "technology", "lasvegas", "askbanyan", "movies"],
    devon_vegas: ["lasvegas", "askbanyan", "games", "music", "banyanboards"],
    sam_k: ["movies", "music", "technology", "banyanboards"],
    elena_r: ["askbanyan", "news", "technology", "movies"],
    marcus_t: ["games", "technology", "music", "banyanboards"],
    priya_v: ["news", "technology", "askbanyan", "lasvegas"],
  };
  for (const [handle, slugs] of Object.entries(memberships)) {
    const ctx = userCtx(ids[handle]!);
    for (const slug of slugs) {
      await store.actions.toggleJoin({ slug }, ctx);
    }
  }

  const followPairs: [string, string][] = [
    ["maya_lin", "devon_vegas"],
    ["maya_lin", "sam_k"],
    ["maya_lin", "priya_v"],
    ["maya_lin", "elena_r"],
    ["devon_vegas", "maya_lin"],
    ["sam_k", "maya_lin"],
    ["elena_r", "maya_lin"],
    ["priya_v", "maya_lin"],
    ["marcus_t", "sam_k"],
  ];
  for (const [from, to] of followPairs) {
    await store.actions.toggleFollow({ handle: to }, userCtx(ids[from]!));
  }

  type SeedPost = {
    by: string;
    branch: string;
    pinned?: boolean;
    title: string;
    body: string;
    linkUrl?: string;
    votes: string[];
    comments: { by: string; body: string; replyTo?: number }[];
  };

  const posts: SeedPost[] = [
    {
      by: "maya_lin",
      branch: "banyanboards",
      pinned: true,
      title: "Welcome to Banyan Boards — the home of knowledge #welcome #openweb",
      body: "Glad you're here! This is a live simulation of Banyan Boards populated with sample communities, threads, nested discussions, votes, follows, and messages.\n\nTry browsing any board, clicking #hashtags, checking Recently Visited, or signing in as @maya_lin (password: DemoPassword123!) to test the Following tab, Saved folders, Inbox, and Mod Tools.",
      votes: ["maya_lin", "devon_vegas", "sam_k", "elena_r", "marcus_t", "priya_v"],
      comments: [
        { by: "devon_vegas", body: "Love how snappy this feels on mobile, especially the OLED dark mode + floating bottom bar. Already joined b/lasvegas!" },
        { by: "priya_v", body: "Built-in RSS feeds per board is such an underrated feature. Added b/technology and b/news to my reader immediately." },
        { by: "elena_r", body: "First community site in years that doesn't feel exhausting to read. Excited to watch it grow!" },
      ],
    },
    {
      by: "devon_vegas",
      branch: "lasvegas",
      title: "Best off-Strip coffee shops to actually read or get work done in 2026? #lasvegas #coffee",
      body: "Looking for spots with real seating, decent natural light, and great espresso that aren't packed wall-to-wall by 9am. Bonus points for Arts District, Chinatown, or Summerlin.\n\nMy current top two are Vesta on Main St and Gabi Coffee on Spring Mountain, but I want to expand the rotation.",
      votes: ["devon_vegas", "maya_lin", "priya_v", "elena_r", "sam_k"],
      comments: [
        { by: "maya_lin", body: "Mothership Coffee in Downtown or Ferguson's Motel courtyard when the weather is cool — hard to beat early in the morning." },
        { by: "priya_v", body: "Seconding Vesta! Also check out PublicUs on Fremont if you don't mind a slightly livelier vibe and want good pastries." },
        { by: "devon_vegas", body: "Ooh Ferguson's courtyard is a great call — completely forgot how quiet it is on weekday mornings.", replyTo: 0 },
      ],
    },
    {
      by: "maya_lin",
      branch: "technology",
      title: "Why lightweight web apps beat bloated SPAs on real-world phones #openweb #performance",
      body: "We tested load times on a 4-year-old Android phone over spotty cellular data. Shipping real server-rendered HTML with clean URLs and lazy-loading heavy chunks cut time-to-first-read by almost 70%.\n\nThe web platform already gives us links, history, caching, and RSS for free — leaning into them instead of fighting them makes everything feel instant.",
      linkUrl: "https://web.dev/explore/fast",
      votes: ["maya_lin", "sam_k", "marcus_t", "priya_v", "elena_r", "devon_vegas"],
      comments: [
        { by: "marcus_t", body: "100%. So many modern sites ship 4MB of JS just to render three paragraphs of text. Fast software feels respectful of people's time." },
        { by: "sam_k", body: "Real links you can middle-click to open in a new tab shouldn't feel revolutionary in 2026, yet here we are." },
        { by: "maya_lin", body: "Right?! Middle-click and copy-link are table stakes for any knowledge community.", replyTo: 1 },
        { by: "elena_r", body: "My students use older school Chromebooks all day and the difference between a lean site and a bloated one is night and day." },
      ],
    },
    {
      by: "elena_r",
      branch: "askbanyan",
      title: "What's one rabbit hole you fell down recently that genuinely changed how you see the world? #learning #books",
      body: "Could be a book, a documentary, an obscure Wikipedia chain, or a skill you picked up. I spent last weekend reading about how Pacific wayfinders navigated thousands of miles of open ocean using wave refraction patterns and star compasses, and my mind is still blown.",
      votes: ["elena_r", "maya_lin", "sam_k", "priya_v", "marcus_t"],
      comments: [
        { by: "sam_k", body: "How mechanical watches keep time without batteries — specifically the Swiss lever escapement. Once you see an animation of it, it clicks forever." },
        { by: "priya_v", body: "Urban heat islands and how a single block of mature shade trees can drop street-level temperatures by 10+ degrees." },
        { by: "maya_lin", body: "Wait, that ties right into Vegas! Desert canopy planning is fascinating.", replyTo: 1 },
      ],
    },
    {
      by: "sam_k",
      branch: "movies",
      title: "Rewatched Arrival (2016) last night — still the best sci-fi film of the last 15 years #cinema #scifi",
      body: "Jóhann Jóhannsson's score, Bradford Young's natural lighting, and a story that treats linguistics and patience as the actual superpower instead of explosions. Every single frame holds up a decade later.\n\nWhat's your pick for modern sci-fi that'll still be studied 30 years from now?",
      votes: ["sam_k", "maya_lin", "elena_r", "marcus_t"],
      comments: [
        { by: "elena_r", body: "Arrival is unbeatable. I'd put Children of Men right alongside it — the cinematography feels completely timeless." },
        { by: "marcus_t", body: "Ex Machina and Blade Runner 2049 for me. Denis Villeneuve really defined the whole decade of thoughtful sci-fi." },
      ],
    },
    {
      by: "marcus_t",
      branch: "games",
      title: "What's a game with an incredible soundtrack you still listen to while working? #games #music",
      body: "Mine is still Hollow Knight (City of Tears on a rainy day is undefeated) and Outer Wilds. Something about acoustic guitar + subtle synth loops puts my brain straight into flow state.",
      votes: ["marcus_t", "devon_vegas", "sam_k", "maya_lin"],
      comments: [
        { by: "devon_vegas", body: "Minecraft Volume Alpha + Stardew Valley. Instant calm." },
        { by: "sam_k", body: "Citizen Sleeper's soundtrack by Amos Roddy is pure gold for late-night coding or reading." },
      ],
    },
    {
      by: "sam_k",
      branch: "music",
      title: "Drop an album from the last two years that has zero skips front-to-back #music #albums",
      body: "Trying to break out of algorithm playlists and listen to full albums again like we used to. Any genre welcome — jazz, indie, hip-hop, electronic, folk.",
      votes: ["sam_k", "devon_vegas", "priya_v"],
      comments: [
        { by: "priya_v", body: "Khruangbin — A LA SALA. Put it on Sunday morning with coffee and just let it roll." },
        { by: "marcus_t", body: "Floating Points — Cascade if you want pure focus energy." },
      ],
    },
    {
      by: "priya_v",
      branch: "news",
      title: "Public libraries across the US hit record digital + print checkouts this year #libraries #knowledge",
      body: "More cities are expanding Sunday hours, tool libraries, and free museum passes alongside ebooks and research databases. Turns out when you invest in genuine third places that don't ask you to spend $20 just to sit down, people actually show up.",
      linkUrl: "https://www.ala.org",
      votes: ["priya_v", "maya_lin", "elena_r", "devon_vegas", "sam_k"],
      comments: [
        { by: "elena_r", body: "Libraries are the single best institution we have. Ours now lends out telescopes and sewing machines too!" },
      ],
    },
    {
      by: "devon_vegas",
      branch: "lasvegas",
      title: "Red Rock sunrise loop this morning before the wind picked up #lasvegas #outdoors",
      body: "Calico Tanks trail was completely clear at 6:30am and the sandstone light was unreal. Reminder to bring way more water than you think you need even when mornings feel cool.",
      votes: ["devon_vegas", "maya_lin", "elena_r"],
      comments: [
        { by: "maya_lin", body: "6:30am Red Rock is peak Vegas. Worth setting the alarm every single time." },
      ],
    },
  ];

  const savedThreadIds: number[] = [];
  for (const p of posts) {
    const authorCtx = userCtx(ids[p.by]!);
    const { id } = await store.actions.createThread(
      {
        branchSlug: p.branch,
        title: p.title,
        body: p.body,
        linkUrl: p.linkUrl,
      },
      authorCtx,
    );
    if (p.branch === "technology" || p.branch === "askbanyan") savedThreadIds.push(id);
    if (p.pinned) {
      await store.actions.setThreadModFlags({ threadId: id, pinned: true }, userCtx(ids.maya_lin!));
    }
    for (const voter of p.votes) {
      await store.actions.vote({ targetType: "thread", targetId: id, value: 1 }, userCtx(ids[voter]!));
    }
    const commentIds: number[] = [];
    for (const cm of p.comments) {
      const parentId = typeof cm.replyTo === "number" ? commentIds[cm.replyTo] : undefined;
      const { id: cid } = await store.actions.createComment(
        { threadId: id, body: cm.body, parentId },
        userCtx(ids[cm.by]!),
      );
      commentIds.push(cid);
      await store.actions.vote({ targetType: "comment", targetId: cid, value: 1 }, userCtx(ids.maya_lin!));
    }
  }

  // Save posts in a folder and send sample DMs so Inbox + Saved look lived-in
  const mayaCtx = userCtx(ids.maya_lin!);
  const { folder } = await store.actions.createSaveFolder({ name: "Weekend Reading" }, mayaCtx);
  for (const tid of savedThreadIds) {
    await store.actions.moveSaveToFolder({ threadId: tid, folderId: folder.id }, mayaCtx);
  }
  await store.actions.sendMessage(
    { handle: "maya_lin", body: "Hey Maya! Welcome to the Banyan simulation — try the Following tab and Inbox!" },
    userCtx(ids.devon_vegas!),
  );
  await store.actions.sendMessage(
    { handle: "maya_lin", body: "Just dropped a couple sci-fi recs in b/movies whenever you're free to check them out." },
    userCtx(ids.sam_k!),
  );

  console.log(`Seeded Banyan demo simulation (${users.length} users, ${posts.length} threads).`);
}

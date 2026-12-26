import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildModerationPayload,
  createOpenAiModChecker,
  evaluateModerationResult,
  NEUTRAL_BLOCK_MESSAGE,
  type AiModCheckFn,
} from "../server/ai-mod.js";
import { createDrizzleSqliteStore } from "../server/store/drizzle-sqlite.js";

describe("OpenAI omni-moderation-latest safety filter", () => {
  it("builds multimodal omni-moderation-latest payloads with text and image_url", () => {
    const payload = buildModerationPayload({
      kind: "thread",
      title: "Cool photo",
      body: "Taken at sunset",
      imageUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
    assert.ok(payload);
    assert.equal(payload.model, "omni-moderation-latest");
    assert.equal(payload.input.length, 2);
    assert.deepEqual(payload.input[0], { type: "text", text: "Cool photo\n\nTaken at sunset" });
    assert.deepEqual(payload.input[1], {
      type: "image_url",
      image_url: { url: "data:image/png;base64,iVBORw0KGgo=" },
    });
    assert.equal(buildModerationPayload({ kind: "comment", body: "   " }), null);
  });

  it("enforces zero-tolerance hard blocks, auto-NSFW blur, borderline flags, and clean allows", () => {
    const severe = evaluateModerationResult({
      flagged: true,
      categories: { "sexual/minors": true },
      category_scores: { "sexual/minors": 0.42 },
    });
    assert.equal(severe.action, "block");
    assert.equal(severe.publicMessage, NEUTRAL_BLOCK_MESSAGE);
    assert.doesNotMatch(severe.publicMessage, /\bAI\b|OpenAI|model/i);

    const unmarkedAdult = evaluateModerationResult(
      {
        flagged: true,
        categories: { sexual: true },
        category_scores: { sexual: 0.72 },
      },
      { isNsfw: false },
    );
    assert.equal(unmarkedAdult.action, "block");
    assert.equal(unmarkedAdult.autoNsfw, false);
    assert.equal(unmarkedAdult.publicMessage, NEUTRAL_BLOCK_MESSAGE);

    const markedAdult = evaluateModerationResult(
      {
        flagged: true,
        categories: { sexual: true },
        category_scores: { sexual: 0.72 },
      },
      { isNsfw: true },
    );
    assert.equal(markedAdult.action, "allow");
    assert.equal(markedAdult.autoNsfw, false);

    const borderline = evaluateModerationResult({
      flagged: false,
      categories: {},
      category_scores: { harassment: 0.52 },
    });
    assert.equal(borderline.action, "flag");
    assert.equal(borderline.autoNsfw, false);
    assert.match(borderline.internalReason, /harassment/i);

    const highHarassment = evaluateModerationResult({
      flagged: false,
      categories: {},
      category_scores: { harassment: 0.7 },
    });
    assert.equal(highHarassment.action, "block");
    assert.equal(highHarassment.publicMessage, NEUTRAL_BLOCK_MESSAGE);

    const clean = evaluateModerationResult({
      flagged: false,
      categories: {},
      category_scores: { harassment: 0.01, violence: 0.002 },
    });
    assert.equal(clean.action, "allow");
  });

  it("no-ops without API key, calls /v1/moderations when configured, and fails open on errors", async () => {
    let called = 0;
    const stubFetch: typeof fetch = async () => {
      called++;
      return new Response("{}", { status: 200 });
    };

    const disabledChecker = createOpenAiModChecker({ apiKey: "", env: {}, fetchFn: stubFetch });
    const resNoKey = await disabledChecker({ kind: "comment", body: "Hello world" });
    assert.equal(resNoKey.action, "allow");
    assert.equal(resNoKey.skipped, true);
    assert.equal(called, 0);

    let capturedUrl = "";
    let capturedAuth = "";
    let capturedBody = "";
    const activeChecker = createOpenAiModChecker({
      apiKey: "test-key-123",
      env: {},
      fetchFn: async (url, init) => {
        capturedUrl = String(url);
        capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
        capturedBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            id: "modr-1",
            model: "omni-moderation-latest",
            results: [
              {
                flagged: true,
                categories: { "harassment/threatening": true },
                category_scores: { "harassment/threatening": 0.94 },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const blocked = await activeChecker({
      kind: "thread",
      title: "Bad post",
      body: "Severe threat",
      imageUrl: "data:image/webp;base64,UklGRg==",
    });
    assert.equal(capturedUrl, "https://api.openai.com/v1/moderations");
    assert.equal(capturedAuth, "Bearer test-key-123");
    assert.ok(capturedBody.includes("omni-moderation-latest"));
    assert.ok(capturedBody.includes("image_url"));
    assert.equal(blocked.action, "block");
    assert.equal(blocked.publicMessage, NEUTRAL_BLOCK_MESSAGE);

    const failingChecker = createOpenAiModChecker({
      apiKey: "test-key-123",
      env: {},
      fetchFn: async () => new Response("server error", { status: 503 }),
    });
    const failOpen = await failingChecker({ kind: "comment", body: "Legit comment during outage" });
    assert.equal(failOpen.action, "allow");
    assert.equal(failOpen.skipped, true);
  });

  it("integrates block, auto-NSFW flag, and edit checks into Drizzle SQLite store", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "banyan-aimod-"));
    const dbFile = path.join(tmpDir, "test.db");

    const mockSafety: AiModCheckFn = async (req) => {
      const combined = `${req.title ?? ""} ${req.body ?? ""}`.toLowerCase();
      if (combined.includes("severe_violation")) {
        return {
          action: "block",
          autoNsfw: false,
          topCategory: "violence/graphic",
          topScore: 0.95,
          internalReason: "Safety filter blocked (graphic violence)",
          publicMessage: NEUTRAL_BLOCK_MESSAGE,
        };
      }
      if (combined.includes("unmarked_adult") && !req.isNsfw) {
        return {
          action: "flag",
          autoNsfw: true,
          topCategory: "sexual",
          topScore: 0.78,
          internalReason: "Safety filter: auto-marked 18+ for review (adult content)",
          publicMessage: "",
        };
      }
      if (combined.includes("borderline_comment")) {
        return {
          action: "flag",
          autoNsfw: false,
          topCategory: "harassment",
          topScore: 0.61,
          internalReason: "Safety filter review (harassment)",
          publicMessage: "",
        };
      }
      return {
        action: "allow",
        autoNsfw: false,
        topCategory: null,
        topScore: 0.01,
        internalReason: "",
        publicMessage: "",
      };
    };

    const store = createDrizzleSqliteStore({
      url: `file:${dbFile}`,
      checkContentSafety: mockSafety,
    });
    await store.init();
    try {
      await store.actions.ensureStarterBranches({}, { profileId: null, sessionTokenHash: null });

      let session: string | null = null;
      const user = await store.actions.saveProfile(
        { handle: "modtester", name: "Tester", contact: "tester@example.com", password: "password1234" },
        {
          profileId: null,
          sessionTokenHash: null,
          setSessionToken: (t) => { session = t; },
        },
      );
      const ctx = { profileId: user.profile.id, sessionTokenHash: session };

      // 1. Severe violation is blocked with neutral message + logged in Mod Log
      await assert.rejects(
        () =>
          store.actions.createThread(
            { branchSlug: "technology", title: "Severe_violation test", body: "blocked" },
            ctx,
          ),
        (err: Error) => {
          assert.equal(err.message, NEUTRAL_BLOCK_MESSAGE);
          assert.doesNotMatch(err.message, /\bAI\b|OpenAI/i);
          return true;
        },
      );

      // 2. Unmarked adult post auto-flips to nsfw=true and queues a report
      const adultRes = await store.actions.createThread(
        { branchSlug: "technology", title: "Unmarked_adult photo", body: "check this out" },
        ctx,
      );
      const loaded = await store.actions.getThread({ id: adultRes.id }, ctx);
      assert.equal(loaded.thread?.nsfw, true);

      // 3. Borderline comment publishes and queues review
      const commentRes = await store.actions.createComment(
        { threadId: adultRes.id, body: "This is a borderline_comment for review" },
        ctx,
      );
      assert.ok(commentRes.id > 0);

      // 4. Editing a comment into a severe violation is blocked and preserves original body
      await assert.rejects(
        () => store.actions.editComment({ commentId: commentRes.id, body: "now severe_violation" }, ctx),
        /community safety guidelines/i,
      );
      const afterEdit = await store.actions.getThread({ id: adultRes.id }, ctx);
      assert.equal(afterEdit.comments[0]?.body, "This is a borderline_comment for review");

      const branchInfo = await store.actions.getBranch({ slug: "technology" }, ctx);
      assert.ok(branchInfo.modLog.some((l) => l.action === "safety_block"));
      assert.ok(branchInfo.modLog.some((l) => l.action === "safety_flag"));
    } finally {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

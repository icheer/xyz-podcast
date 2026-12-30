import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as api from "../public/js/api.js";
import * as overlayHistory from "../public/js/overlayHistory.js";
import * as storage from "../public/js/storage.js";
import * as utils from "../public/js/utils.js";
import PlaylistDrawer from "../public/js/components/PlaylistDrawer.js";
import EpisodeView from "../public/js/components/EpisodeView.js";
import PlayerBar from "../public/js/components/PlayerBar.js";

// The root component mounts itself when imported, so its methods are loaded
// from source and driven with a fake <audio> element and a fake localStorage.
const START_MARK = "\n  methods: {\n";
const END_MARK = "\n  },\n  template: `";

const memory = new Map();
test.beforeEach(() => memory.clear());
globalThis.window = {
  localStorage: {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  },
  addEventListener() {},
  removeEventListener() {},
};

function loadRootMethods() {
  const source = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const start = source.indexOf(START_MARK);
  const end = source.indexOf(END_MARK, start);
  assert.notEqual(start, -1, "could not find the root component's methods block in app.js");
  assert.notEqual(end, -1, "could not find the end of the methods block in app.js");
  const deps = { ...storage, ...utils, ...api, ...overlayHistory };
  return new Function(...Object.keys(deps), `return {${source.slice(start + START_MARK.length, end)}};`)(
    ...Object.values(deps)
  );
}

const methods = loadRootMethods();
const settle = () => new Promise((resolve) => setImmediate(resolve));
const track = (eid) => ({
  eid,
  pid: `pod-${eid}`,
  title: `Episode ${eid}`,
  podcastName: "Podcast",
  image: "",
  duration: 600,
  enclosureUrl: `https://media.example/${eid}.m4a`,
});

/** The root component's real methods bound to a minimal fake of their surroundings. */
function createHarness({ queue, currentEid, currentTime = 0, duration = 0, paused = true, ended = false }) {
  const toasts = [];
  const calls = [];
  const audio = {
    src: "",
    currentTime,
    duration,
    paused,
    ended,
    playbackRate: 1,
    muted: false,
    calls,
    load() {
      calls.push("load");
      audio.ended = false;
    },
    pause() {
      calls.push("pause");
      audio.paused = true;
    },
    async play() {
      calls.push("play");
      audio.paused = false;
      audio.ended = false;
    },
    removeAttribute(name) {
      if (name === "src") audio.src = "";
    },
    getAttribute(name) {
      return name === "src" ? audio.src : null;
    },
  };
  const ctx = { ...methods };
  for (const name of Object.keys(methods)) ctx[name] = methods[name].bind(ctx);
  ctx.$refs = { audioEl: audio };
  ctx.player = {
    queue,
    currentEid,
    progressMap: storage.loadProgressMap(),
    favorites: [],
    isPlaying: !paused,
    isBuffering: false,
    isMuted: false,
    currentTime,
    duration,
    playbackRate: 1,
    loopMode: "sequential",
    sleepMode: "off",
  };
  ctx.showToast = (message) => toasts.push(message);
  ctx.setExpanded = () => {};
  const current = queue.find((item) => item.eid === currentEid);
  audio.src = current?.enclosureUrl || "";
  return { ctx, audio, toasts };
}

function savedProgress(eid) {
  const entry = storage.loadProgressMap()[eid];
  return entry && { currentTime: entry.currentTime, duration: entry.duration, finished: entry.finished };
}

test("a shared start overrides resume once, even for the paused episode", async () => {
  for (const current of [true, false]) {
    for (const start of [0, 123]) {
      const episode = track("a");
      const { ctx, audio } = createHarness({
        queue: [episode, track("b")], currentEid: current ? "a" : "b", currentTime: 234, duration: 600,
      });
      audio.readyState = 1;
      ctx.player.progressMap.a = { currentTime: 234, duration: 600 };
      const view = {
        ...EpisodeView.methods, episode, player: ctx.player, playerActions: ctx,
        $route: { query: { t: String(start) } },
        get isCurrent() { return ctx.player.currentEid === episode.eid; },
        get shareStart() { return EpisodeView.computed.shareStart.call(this); },
      };
      assert.equal(view.shareStart, start);
      assert.equal(audio.currentTime, 234);
      view.handlePlayClick();
      if (!current) ctx.onAudioLoadedMetadata();
      await settle();
      assert.equal(audio.currentTime, start);
      assert.equal(audio.paused, false);
      assert.equal(view.shareStart, null);
      audio.currentTime = start + 10;
      view.handlePlayClick();
      assert.equal(audio.paused, true);
      view.handlePlayClick();
      assert.equal(audio.currentTime, start + 10);
    }
  }
});

test("an episode is removed and saved as finished before the next episode starts", async () => {
  const a = track("a");
  const b = track("b");
  const { ctx, audio } = createHarness({ queue: [a, b], currentEid: "a", currentTime: 600, duration: 600, ended: true });

  ctx.onAudioEnded();
  assert.deepEqual(storage.loadQueue(), { items: [b], currentEid: "b" });
  await settle();

  assert.deepEqual(savedProgress("a"), { currentTime: 600, duration: 600, finished: true });
  assert.equal(ctx.player.currentEid, "b");
  assert.equal(audio.src, b.enclosureUrl);
  assert.deepEqual(audio.calls, ["load", "play"], "the next episode starts playing");
});

test("the last episode clears the player and stays marked as finished after pagehide", async () => {
  const { ctx, audio } = createHarness({ queue: [track("a")], currentEid: "a", currentTime: 600, duration: 600, ended: true });

  ctx.onAudioEnded();
  await settle();
  // pagehide / beforeunload flush the progress of the current episode.
  ctx.flushProgressNow();

  assert.deepEqual(storage.loadQueue(), { items: [], currentEid: null });
  assert.equal(ctx.player.currentEid, null);
  assert.equal(audio.src, "");
  assert.deepEqual(savedProgress("a"), { currentTime: 600, duration: 600, finished: true });
});

test("finish-episode sleep removes the episode and loads the next one paused", () => {
  const a = track("a");
  const b = track("b");
  const { ctx, audio } = createHarness({ queue: [a, b], currentEid: "a", currentTime: 600, duration: 600, ended: true });
  ctx.player.sleepMode = "episode";
  ctx.player.loopMode = "repeat-one";

  ctx.onAudioEnded();

  assert.deepEqual(storage.loadQueue(), { items: [b], currentEid: "b" });
  assert.equal(ctx.player.sleepMode, "off");
  assert.equal(savedProgress("a").finished, true);
  assert.equal(audio.src, b.enclosureUrl);
  assert.deepEqual(audio.calls, ["load"]);
});

test("single-episode repeat keeps playing the current episode", () => {
  const a = track("a");
  const { ctx, audio } = createHarness({ queue: [a], currentEid: "a", currentTime: 600, duration: 600, ended: true });
  ctx.player.loopMode = "repeat-one";

  ctx.onAudioEnded();

  assert.deepEqual(ctx.player.queue, [a]);
  assert.equal(audio.currentTime, 0);
  assert.deepEqual(audio.calls, ["play"]);
});

test("finishing the queue tail wraps to the remaining head, autoplaying only in list repeat", () => {
  const a = track("a");
  const b = track("b");
  for (const mode of ["sequential", "repeat-all"]) {
    const { ctx, audio } = createHarness({ queue: [a, b], currentEid: "b", currentTime: 600, duration: 600, ended: true });
    ctx.player.loopMode = mode;

    ctx.onAudioEnded();

    assert.deepEqual(storage.loadQueue(), { items: [a], currentEid: "a" });
    assert.equal(audio.src, a.enclosureUrl);
    assert.deepEqual(audio.calls, mode === "repeat-all" ? ["load", "play"] : ["load"]);
  }
});

test("undoing a manual removal does not reinsert an episode that just finished", () => {
  const a = track("a");
  const b = track("b");
  const c = track("c");
  const { ctx, audio } = createHarness({ queue: [a, b, c], currentEid: "a", currentTime: 600, duration: 600, ended: true });
  const drawer = {
    ...PlaylistDrawer.data(),
    ...PlaylistDrawer.methods,
    player: ctx.player,
    playerActions: ctx,
  };
  drawer.removeItem(c);
  ctx.onAudioEnded();
  drawer.undoRemove();

  assert.deepEqual(storage.loadQueue(), { items: [b, c], currentEid: "b" });
  assert.equal(audio.src, b.enclosureUrl);
});

test("removing the current episode while paused loads the next one without playing it", async () => {
  const a = track("a");
  const b = track("b");
  const { ctx, audio } = createHarness({ queue: [a, b], currentEid: "a", currentTime: 120, duration: 600, paused: true });

  await ctx.removeFromQueue("a");
  await settle();

  assert.equal(ctx.player.currentEid, "b");
  assert.deepEqual(ctx.player.queue.map((item) => item.eid), ["b"]);
  assert.equal(audio.src, b.enclosureUrl);
  assert.ok(audio.calls.includes("load"), "the next episode is loaded");
  assert.ok(!audio.calls.includes("play"), "a paused player must not start playing");
  assert.equal(audio.paused, true);
  assert.equal(ctx.player.isPlaying, false);
  assert.equal(ctx.player.isBuffering, false, "the play button is shown, not a spinner");
});

test("removing the current episode while playing starts the next one", async () => {
  const a = track("a");
  const b = track("b");
  const { ctx, audio } = createHarness({ queue: [a, b], currentEid: "a", currentTime: 120, duration: 600, paused: false });

  await ctx.removeFromQueue("a");
  await settle();

  assert.equal(ctx.player.currentEid, "b");
  assert.deepEqual(audio.calls, ["load", "play"]);
  assert.equal(audio.paused, false);
});

test("switching to another episode in the middle saves the position without marking it finished", async () => {
  const a = track("a");
  const b = track("b");
  const { ctx, audio } = createHarness({ queue: [a, b], currentEid: "a", currentTime: 120, duration: 600, paused: false });

  await ctx.playTrack(b, { moveToFront: true });

  assert.deepEqual(savedProgress("a"), { currentTime: 120, duration: 600, finished: false });
  assert.deepEqual(ctx.player.queue.map((item) => item.eid), ["b", "a"]);
  assert.deepEqual(audio.calls, ["load", "play"]);
});

test("Escape closes the share menu first and only collapses the player on the next press", () => {
  const expandedCalls = [];
  let toggleFocused = false;
  const bar = {
    ...PlayerBar.data(),
    ...PlayerBar.methods,
    shareOptions: [{ data: { title: "Ep", url: "https://example.test/episode/a?t=0" }, label: "从头开始" }],
    manualLink: "https://example.test/episode/a?t=0",
    $refs: { shareToggle: { focus: () => { toggleFocused = true; } } },
    playerActions: { setExpanded: (open) => expandedCalls.push(open) },
  };

  bar.onOverlayEscape();
  assert.equal(bar.shareOptions, null);
  assert.equal(bar.manualLink, "");
  assert.equal(toggleFocused, true);
  assert.deepEqual(expandedCalls, []);

  bar.onOverlayEscape();
  assert.deepEqual(expandedCalls, [false]);
});

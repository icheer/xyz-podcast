import { PLAYBACK_RATES } from "../storage.js";
import { formatDurationSeconds } from "../utils.js";
import AppIcon from "./AppIcon.js";

const LOOP_LABELS = {
  sequential: "顺序播放",
  "repeat-all": "列表循环",
  "repeat-one": "单曲循环",
};

const SLEEP_OPTIONS = [
  { key: "off", label: "关闭" },
  { key: "episode", label: "播完本集" },
  { key: 15, label: "15分" },
  { key: 30, label: "30分" },
  { key: 45, label: "45分" },
  { key: 60, label: "60分" },
];

export default {
  name: "PlayerBar",
  components: { AppIcon },
  inject: ["player", "playerActions"],
  data() {
    return {
      isScrubbing: false,
      scrubValue: 0,
      showRatePicker: false,
      showSleepPicker: false,
      shareOptions: null,
      manualLink: "",
    };
  },
  computed: {
    track() {
      return this.playerActions.getCurrentTrack();
    },
    effectiveDuration() {
      return this.player.duration || this.track?.duration || 0;
    },
    displayCurrentTime() {
      return this.isScrubbing ? this.scrubValue : this.player.currentTime;
    },
    progressPercent() {
      const dur = this.effectiveDuration;
      if (!dur || dur <= 0) return 0;
      return Math.min(100, Math.max(0, (this.displayCurrentTime / dur) * 100));
    },
    loopLabel() {
      return LOOP_LABELS[this.player.loopMode] || "顺序播放";
    },
    rates() {
      return PLAYBACK_RATES;
    },
    sleepOptions() {
      return SLEEP_OPTIONS;
    },
    sleepActive() {
      return this.player.sleepMode && this.player.sleepMode !== "off";
    },
    sleepLabel() {
      if (this.player.sleepMode === "episode") return "播完停";
      if (this.player.sleepMode === "timer" && this.player.sleepRemainingSec > 0) {
        return formatDurationSeconds(this.player.sleepRemainingSec);
      }
      return "定时";
    },
  },
  watch: {
    "player.currentEid": "closeShare",
    "player.expanded": "closeShare",
  },
  methods: {
    formatDurationSeconds,
    closeShare() {
      this.shareOptions = null;
      this.manualLink = "";
    },
    onOverlayEscape() {
      if (this.shareOptions) {
        this.finishShare();
        return;
      }
      this.playerActions.setExpanded(false);
    },
    toggleShare() {
      if (this.shareOptions) return this.closeShare();
      this.showRatePicker = this.showSleepPicker = false;
      // Snapshot once so a running episode doesn't shift the moment being shared.
      const moment = Math.floor(this.displayCurrentTime);
      const starts = moment > 0 && moment < this.effectiveDuration ? [0, moment] : [0];
      this.shareOptions = starts.map(seconds => {
        const url = new URL(`/episode/${encodeURIComponent(this.track.eid)}`, location.origin);
        url.searchParams.set("t", seconds);
        const data = { title: this.track.title, url: url.href };
        return {
          data,
          label: seconds ? `从 ${formatDurationSeconds(seconds)} 开始` : "从头开始",
          native: typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare(data)),
        };
      });
      this.$nextTick(() => this.$refs.sharePanel?.querySelector("button")?.focus({ preventScroll: true }));
    },
    finishShare() {
      this.closeShare();
      this.$refs.shareToggle?.focus({ preventScroll: true });
    },
    async shareEpisode(option) {
      try {
        await navigator.share(option.data);
        if (this.shareOptions?.includes(option)) this.finishShare();
      } catch (err) {
        if (err?.name === "AbortError" || !this.shareOptions?.includes(option)) return;
        this.playerActions.showToast("系统分享不可用，请复制链接");
      }
    },
    async copyEpisodeLink(option) {
      try {
        await navigator.clipboard.writeText(option.data.url);
        if (!this.shareOptions?.includes(option)) return;
        this.finishShare();
        this.playerActions.showToast(`已复制链接 · ${option.label}`);
      } catch {
        if (!this.shareOptions?.includes(option)) return;
        this.manualLink = option.data.url;
        this.$nextTick(() => this.$refs.manualLink?.select());
      }
    },
    toggleRatePicker() {
      this.showRatePicker = !this.showRatePicker;
      if (this.showRatePicker) this.showSleepPicker = false;
    },
    selectPlaybackRate(rate) {
      this.playerActions.setPlaybackRate(rate);
      this.showRatePicker = false;
      this.$refs.rateToggle?.focus({ preventScroll: true });
    },
    toggleSleepPicker() {
      this.showSleepPicker = !this.showSleepPicker;
      if (this.showSleepPicker) this.showRatePicker = false;
    },
    isSleepOptionSelected(optKey) {
      if (optKey === "off") return !this.sleepActive;
      if (optKey === "episode") return this.player.sleepMode === "episode";
      return false;
    },
    onScrubInput(evt) {
      this.isScrubbing = true;
      this.scrubValue = Number(evt.target.value) || 0;
    },
    onScrubChange(evt) {
      const target = Number(evt.target.value) || 0;
      this.isScrubbing = false;
      this.playerActions.seekTo(target);
    },
    openEpisodePage() {
      if (!this.track?.eid) return;
      this.playerActions.navigateFromPlayer(`/episode/${this.track.eid}`);
    },
    openPodcastPage() {
      if (!this.track?.pid) return;
      this.playerActions.navigateFromPlayer(`/podcast/${this.track.pid}`);
    },
  },
  template: `
    <div v-if="track">
      <!-- Bottom Sticky Mini Player -->
      <aside class="mini-player" aria-label="迷你播放器">
        <div class="mini-progress-track">
          <div class="mini-progress-fill" :style="{ width: progressPercent + '%' }"></div>
        </div>

        <div class="mini-player-inner">
          <button type="button" class="mini-track" @click="playerActions.setExpanded(true)" aria-label="展开播放器">
            <img v-cover="track.image" class="mini-cover" :alt="track.title" />
            <div class="mini-meta">
              <div class="mini-title">{{ track.title }}</div>
              <div class="mini-sub tabular">
                <span>{{ formatDurationSeconds(displayCurrentTime) }} / {{ formatDurationSeconds(effectiveDuration) }}</span>
                <span v-if="player.isMuted" style="color:var(--accent);font-weight:600;"> · 已静音</span>
                <span v-if="track.podcastName"> · {{ track.podcastName }}</span>
              </div>
            </div>
          </button>

          <div class="mini-controls">
            <button
              type="button"
              class="skip-icon-btn mini-skip"
              @click="playerActions.skipBy(-15)"
              title="后退 15 秒 (←)"
              aria-label="后退 15 秒"
            >
              <app-icon name="skip-back-15" :size="24" />
            </button>

            <button
              type="button"
              class="player-circle-btn primary"
              @click="playerActions.togglePlay()"
              :title="(player.isPlaying ? '暂停' : '播放') + ' (Space)'"
            >
              <app-icon class="buffering-icon" v-if="player.isBuffering" name="loader-circle" :size="18" />
              <app-icon v-else-if="player.isPlaying" name="pause" :size="18" />
              <app-icon v-else name="play" :size="18" />
            </button>

            <button
              type="button"
              class="skip-icon-btn mini-skip"
              @click="playerActions.skipBy(30)"
              title="前进 30 秒 (→)"
              aria-label="前进 30 秒"
            >
              <app-icon name="skip-forward-30" :size="24" />
            </button>

            <button
              type="button"
              class="player-circle-btn mini-list-btn"
              @click="playerActions.setPlaylistOpen(true)"
              title="播放列表"
            >
              <app-icon name="list-music" :size="18" />
            </button>

            <button
              type="button"
              class="player-circle-btn mini-expand-btn"
              @click="playerActions.setExpanded(true)"
              title="展开全屏播放器"
            >
              <app-icon name="chevron-up" :size="18" />
            </button>
          </div>
        </div>
      </aside>

      <!-- Fullscreen Expanded Player Overlay -->
      <transition name="player-sheet"><div v-if="player.expanded" v-dialog-focus="onOverlayEscape" class="full-player-overlay" role="dialog" aria-modal="true" aria-label="播控页">
        <div v-if="track.image" class="player-ambience" aria-hidden="true">
          <img v-cover="track.image" alt="" />
        </div>
        <div class="full-player-inner">
          <div class="full-player-head">
            <button type="button" class="icon-btn" @click="playerActions.setExpanded(false)">
              <app-icon name="chevron-down" :size="18" />
              <span>收起</span>
            </button>
            <div class="player-status">
              <span v-if="player.isPlaying" class="playing-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
              <span>{{ player.isBuffering ? '正在缓冲' : player.isPlaying ? '正在收听' : '已暂停' }}</span>
              <button
                type="button"
                class="icon-btn mute-toggle-btn"
                :class="{ 'is-muted': player.isMuted }"
                @click="playerActions.toggleMute()"
                :title="player.isMuted ? '取消静音 (M)' : '静音 (M)'"
                :aria-label="player.isMuted ? '取消静音' : '静音'"
              >
                <app-icon :name="player.isMuted ? 'volume-x' : 'volume-2'" :size="15" />
              </button>
            </div>
            <button type="button" class="icon-btn" @click="openEpisodePage">
              <span>详情页</span>
            </button>
          </div>

          <div class="full-cover-wrap">
            <img v-cover="track.image" class="full-cover" :alt="track.title" />
          </div>

          <div class="full-titles">
            <h2 @click="openEpisodePage" style="cursor:pointer;">{{ track.title }}</h2>
            <button
              v-if="track.pid"
              type="button"
              class="pod-link"
              @click="openPodcastPage"
            >
              {{ track.podcastName || '前往播客频道' }} →
            </button>
            <div v-else style="font-size: 14px; color: var(--text-secondary);">{{ track.podcastName }}</div>
          </div>

          <div class="scrubber-wrap">
            <input
              type="range"
              class="scrubber-range"
              :style="{ '--progress': progressPercent + '%' }"
              min="0"
              :max="Math.max(1, Math.floor(effectiveDuration))"
              :value="Math.floor(displayCurrentTime)"
              @input="onScrubInput"
              @change="onScrubChange"
              aria-label="播放进度"
            />
            <div class="scrubber-times tabular">
              <span>{{ formatDurationSeconds(displayCurrentTime) }}</span>
              <span>-{{ formatDurationSeconds(Math.max(0, effectiveDuration - displayCurrentTime)) }}</span>
            </div>
          </div>

          <div class="transport-row">
            <button type="button" class="player-circle-btn" @click="playerActions.playPrev()" title="上一集">
              <app-icon name="skip-back" :size="22" />
            </button>

            <button type="button" class="transport-skip" @click="playerActions.skipBy(-15)" title="后退 15 秒 (←)" aria-label="后退 15 秒">
              <app-icon name="skip-back-15" :size="28" />
            </button>

            <button type="button" class="transport-play" @click="playerActions.togglePlay()" :title="(player.isPlaying ? '暂停' : '播放') + ' (Space)'">
              <app-icon class="buffering-icon" v-if="player.isBuffering" name="loader-circle" :size="28" />
              <app-icon v-else-if="player.isPlaying" name="pause" :size="28" />
              <app-icon v-else name="play" :size="28" />
            </button>

            <button type="button" class="transport-skip" @click="playerActions.skipBy(30)" title="前进 30 秒 (→)" aria-label="前进 30 秒">
              <app-icon name="skip-forward-30" :size="28" />
            </button>

            <button type="button" class="player-circle-btn" @click="playerActions.playNext()" title="下一集">
              <app-icon name="skip-forward" :size="22" />
            </button>
          </div>

          <div v-if="showRatePicker" id="playback-rate-picker" class="speed-pills rate-pills" role="group" aria-label="播放倍速">
            <button
              v-for="r in rates"
              :key="r"
              type="button"
              class="speed-pill tabular"
              :class="{ active: player.playbackRate === r }"
              :aria-pressed="player.playbackRate === r"
              @click="selectPlaybackRate(r)"
            >{{ r }}x</button>
          </div>

          <div v-if="showSleepPicker" class="speed-pills" role="group" aria-label="睡眠定时">
            <button
              v-for="opt in sleepOptions"
              :key="String(opt.key)"
              type="button"
              class="speed-pill tabular"
              :class="{ active: isSleepOptionSelected(opt.key) }"
              @click="playerActions.setSleepTimer(opt.key); showSleepPicker = false"
            >{{ opt.label }}</button>
          </div>

          <div class="utility-row">
            <button
              ref="rateToggle"
              type="button"
              class="util-btn"
              :aria-expanded="showRatePicker"
              :aria-controls="showRatePicker ? 'playback-rate-picker' : undefined"
              @click="toggleRatePicker"
              title="调节倍速 (快捷键 [ / ])"
            >
              <strong class="tabular" style="font-size: 14px;">{{ player.playbackRate }}x</strong>
              <span>倍速</span>
            </button>

            <button type="button" class="util-btn" @click="playerActions.cycleLoopMode()">
              <app-icon v-if="player.loopMode === 'repeat-one'" name="repeat-1" :size="18" />
              <app-icon v-else-if="player.loopMode === 'repeat-all'" name="repeat" :size="18" />
              <app-icon v-else name="arrow-right" :size="18" />
              <span>{{ loopLabel }}</span>
            </button>

            <button ref="shareToggle" type="button" class="util-btn share-toggle"
              :class="{ 'is-active': shareOptions }" :aria-expanded="!!shareOptions"
              :aria-controls="shareOptions ? 'share-options' : undefined" @click="toggleShare">
              <app-icon name="share-2" :size="18" />
              <span>分享</span>
            </button>
            <div v-if="shareOptions" ref="sharePanel" id="share-options" class="share-panel"
              role="group" aria-label="分享单集">
              <div v-for="option in shareOptions" :key="option.data.url" class="share-option">
                <span class="tabular">{{ option.label }}</span>
                <button type="button" :aria-label="'复制链接，' + option.label" @click="copyEpisodeLink(option)">
                  <app-icon name="link" :size="15" />复制链接
                </button>
                <button v-if="option.native" type="button" class="share-native"
                  :aria-label="'系统分享，' + option.label" @click="shareEpisode(option)">分享</button>
              </div>
              <label v-if="manualLink" class="share-manual">请手动复制链接
                <input ref="manualLink" readonly :value="manualLink" @click="$event.target.select()" />
              </label>
            </div>

            <button
              type="button"
              class="util-btn"
              :class="{ 'is-active': sleepActive }"
              @click="toggleSleepPicker"
            >
              <app-icon name="timer" :size="18" />
              <span class="tabular">{{ sleepLabel }}</span>
            </button>

            <button type="button" class="util-btn" @click="playerActions.setPlaylistOpen(true)">
              <app-icon name="list-music" :size="18" />
              <span>列表 ({{ player.queue.length }})</span>
            </button>
          </div>
        </div>
        <div v-if="shareOptions" class="share-backdrop" aria-hidden="true" @click.stop="closeShare"></div>
      </div></transition>
    </div>
  `,
};

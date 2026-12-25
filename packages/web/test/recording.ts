// An <audio> that does what the test says, and breaks down in the ways browsers do (as measured).

export class Recording extends EventTarget {
  dataset: Record<string, string> = {};
  src = "gateway";
  duration = 1000;
  readyState = 0;
  paused = true;
  ended = false;
  seeking = false;
  error: { code: number } | null = null;
  store: [from: number, to: number][] = [];
  loads: string[] = [];
  /** What comes of loading it: does it play? */
  plays = (_src: string): boolean | Promise<boolean> => true;
  /** WebKit's: with the metadata it may not know the length yet, and nothing tells when it does. */
  learnsLater = false;
  /** Safari's: once it's broken it says that it's at the beginning, and takes no other place. */
  forgets = false;
  #time = 0;
  get currentTime() {
    return this.error && this.forgets ? 0 : this.#time;
  }
  set currentTime(sec: number) {
    if (this.error && this.forgets) return;
    this.#time = Math.max(0, Math.min(sec, this.duration));
    this.ended &&= this.#time === this.duration;
  }
  get currentSrc() {
    return this.src;
  }
  closest() {
    return null;
  }
  get buffered() {
    return { length: this.store.length, start: (i: number) => this.store[i]![0], end: (i: number) => this.store[i]![1] };
  }

  say(type: string) {
    const timeStamp = { value: performance.now() }; // Bun has 0 there
    document.dispatchEvent(Object.defineProperties(new Event(type), { target: { value: this }, timeStamp })); // to progress.ts
    this.dispatchEvent(Object.defineProperties(new Event(type), { timeStamp }));
  }
  sound(sec = 2) {
    this.say("playing");
    this.goOn(sec);
  }
  goOn(sec: number) {
    this.currentTime += sec;
    this.say("timeupdate");
  }

  async load() {
    this.loads.push(this.src);
    Object.assign(this, { error: null, paused: true, ended: false, readyState: 0 });
    const elsewhere = this.currentTime > 0;
    this.currentTime = 0;
    const nth = this.loads.length;
    const plays = await this.plays(this.src);
    if (nth !== this.loads.length) return; // another one is in it by now
    if (elsewhere) this.say("timeupdate"); // browsers tell, though nothing is there yet
    if (!plays) return this.breakDown();
    this.readyState = 1;
    const { duration } = this;
    if (this.learnsLater) this.duration = 0;
    this.say("loadedmetadata");
    this.duration = duration;
    this.readyState = 4;
    this.say("canplay");
    if (!this.paused) this.sound();
  }
  async play() {
    if (!this.paused) return;
    if (this.ended) Object.assign(this, { ended: false, currentTime: 0 });
    this.paused = false;
    this.say("play");
    if (this.readyState > 2 && !this.error) this.sound();
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.say("pause");
  }
  /** It has played to the end, or Firefox says so when what it had in store has run out. */
  end() {
    Object.assign(this, { paused: true, ended: true, currentTime: this.duration });
    for (const type of ["timeupdate", "pause", "ended"]) this.say(type);
  }
  /** Chrome's: silent at once, whatever is in store. */
  breakDown() {
    Object.assign(this, { error: { code: 2 }, paused: true });
    this.say("error");
    this.say("pause");
  }
  /** Firefox's and Safari's: it says that it's playing. */
  breakQuietly() {
    this.error = { code: 2 };
    this.say("error");
  }
}

import { LANGUAGES, wordsIn, type Language } from "../../shared/language";
import { MAX_NAME_LENGTH, type MarketPackSummary, type MarketSort } from "../../shared/types";
import { currentLanguage, t } from "../language";
import type { Part, Step, Ui } from "./ui";

/** The marketplace: finding packs others published, adding them to the player's packs, downloading them and unpublishing one's own. */
export class MarketPanel {
  private found: MarketPackSummary[] = [];
  /** The marketplace packs the player added, which their packs list after their own. */
  added: MarketPackSummary[] = [];
  private sort: MarketSort = "new";
  /** Null for every language. */
  private language: Language | null = null;
  private query = "";
  /** The pack whose step is open, as last seen: one taken out of the player's packs keeps its step until it is left. */
  private opened: MarketPackSummary | null = null;
  private busy = false;
  /** The id of the pack that one more press of "Unpublish" takes off. */
  private doomed = "";
  /** Why a request was refused: what was tried, then why. */
  private refused: string[] = [];

  constructor(
    private ui: Ui,
    /** Called when the player unpublished a pack, which changes their own packs' list. */
    private unpublished: () => Promise<void>,
    /** An admin may take down anyone's pack. */
    private isAdmin: () => boolean,
  ) {}

  show() {
    this.language = currentLanguage();
    this.refused = [];
    void this.find();
    this.ui.go(this.browse, "market:query");
  }

  open(pack: MarketPackSummary) {
    this.opened = pack;
    this.refused = [];
    this.ui.go(this.pack, pack.added || pack.mine ? "market:download" : "market:add");
  }

  async loadAdded() {
    const res = await fetch("/api/market?added=1").catch(() => null);
    if (res?.ok) this.added = (await res.json()) as MarketPackSummary[];
  }

  forget() {
    this.added = [];
  }

  private async find() {
    const query = new URLSearchParams({ sort: this.sort, q: this.query, ...(this.language && { language: this.language }) });
    const res = await fetch(`/api/market?${query}`).catch(() => null);
    if (!res?.ok) return void (this.refused = [t().market.notFound]);
    this.found = (await res.json()) as MarketPackSummary[];
    this.refused = [];
  }

  /** Both lists as they now stand, and the open pack with them, unless it is gone from both. */
  private async reload() {
    await Promise.all([this.find(), this.loadAdded()]);
    const id = this.opened?.id;
    const now = this.found.find((pack) => pack.id === id) ?? this.added.find((pack) => pack.id === id);
    if (now) this.opened = now;
    else if (this.opened) this.opened = { ...this.opened, added: false };
  }

  private browse = (): Step => {
    const words = t().market;
    const languages = [...LANGUAGES, null];
    const shiftLanguage = (way: -1 | 1) => {
      this.language = languages[(languages.indexOf(this.language) + way + languages.length) % languages.length]!;
      void this.find();
    };
    const flipSort = () => {
      this.sort = this.sort === "new" ? "used" : "new";
      void this.find();
    };
    const rows = this.found.map(
      (pack): Part => ({ kind: "press", id: `market:${pack.id}`, label: pack.name, value: words.by(pack.author), press: () => this.open(pack) }),
    );
    return {
      title: words.title,
      rows: [
        { kind: "field", id: "market:query", label: words.query, max: MAX_NAME_LENGTH, autocomplete: "off", start: this.query },
        {
          kind: "press",
          id: "market:search",
          label: words.search,
          press: () => {
            this.query = this.ui.value("market:query").trim();
            void this.find();
          },
        },
        { kind: "press", id: "market:sort", label: words.sort, value: this.sort === "new" ? words.newest : words.mostAdded, press: flipSort, shift: flipSort },
        {
          kind: "press",
          id: "market:language",
          label: words.language,
          value: this.language ? wordsIn(this.language).name : words.allLanguages,
          press: () => shiftLanguage(1),
          shift: shiftLanguage,
        },
        { kind: "gap" },
        ...(rows.length ? rows : [{ kind: "note", text: words.none } as Part]),
        ...this.refusal(),
      ],
    };
  };

  private pack = (): Step => {
    const words = t().market;
    const pack = this.opened;
    if (!pack) return { title: words.title, rows: [] };
    return {
      title: pack.name,
      busy: this.busy,
      rows: [
        { kind: "summary", facts: [{ text: words.by(pack.author) }, { text: t().packs.prompts(pack.prompts) }, { text: t().packs.normal(pack.plays.normal) }, { text: t().packs.swarm(pack.plays.swarm) }] },
        { kind: "summary", facts: [{ text: wordsIn(pack.language).name }, { text: words.adds(pack.adds) }, { text: words.published(new Date(pack.published)) }] },
        ...(pack.mine ? [{ kind: "note", text: words.yours } as Part] : []),
        { kind: "gap" },
        ...(pack.mine
          ? []
          : pack.added
          ? [{ kind: "press", id: "market:takeOut", label: words.takeOut, says: words.takeOutPack(pack.name), press: () => void this.change(pack, "DELETE") } as Part]
          : [{ kind: "action", id: "market:add", label: words.add, says: words.addPack(pack.name), press: () => void this.change(pack, "PUT") } as Part, { kind: "gap" } as Part]),
        ...(pack.downloadable || pack.mine
          ? [
              {
                kind: "press",
                id: "market:download",
                label: t().packs.download,
                says: t().packs.downloadPack(pack.name),
                press: () => Object.assign(document.createElement("a"), { href: `/api/market/${pack.id}`, download: "" }).click(),
              } as Part,
            ]
          : []),
        ...(pack.mine || this.isAdmin()
          ? [
              {
                kind: "press",
                id: "market:unpublish",
                label: this.doomed === pack.id ? t().packs.sure : pack.mine ? words.unpublish : words.takeDown,
                says: pack.mine ? words.unpublishPack(pack.name) : words.takeDownPack(pack.name),
                danger: this.doomed === pack.id,
                press: () => void this.unpublish(pack),
                left: () => (this.doomed = ""),
              } as Part,
            ]
          : []),
        ...this.refusal(),
      ],
    };
  };

  private refusal(): Part[] {
    return this.refused.map((text, i): Part => ({ kind: "note", text, bad: i === 0 }));
  }

  /** Adds the pack to the player's packs (PUT), or takes it out (DELETE). */
  private async change(pack: MarketPackSummary, method: "PUT" | "DELETE") {
    this.busy = true;
    this.refused = [];
    let problems: string[] = [];
    try {
      const res = await fetch(`/api/market/${pack.id}/added`, { method });
      if (!res.ok) problems = ((await res.json()) as { problems: string[] }).problems;
    } catch {
      problems = [t().noAnswer];
    }
    await this.reload();
    this.busy = false;
    if (problems.length) this.refused = [t().market.notChanged(pack.name), ...problems];
    else this.ui.focus(method === "PUT" ? "market:takeOut" : "market:add");
  }

  /** Unpublishing, or an admin's taking down, asks first: the second press in a row is the one that does it. */
  private async unpublish(pack: MarketPackSummary) {
    if (this.doomed !== pack.id) return void (this.doomed = pack.id);
    this.busy = true;
    const res = await fetch(pack.mine ? `/api/market/${pack.id}` : `/api/admin/market/${pack.id}`, { method: "DELETE" }).catch(() => null);
    await Promise.all([this.reload(), this.unpublished()]);
    this.busy = false;
    if (!res?.ok) return void (this.refused = [t().market.notChanged(pack.name), t().noAnswer]);
    this.opened = null;
    if (this.ui.top === this.pack) this.ui.back();
  }
}

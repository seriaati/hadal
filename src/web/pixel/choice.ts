import type { PackSummary, Play } from "../../shared/types";
import { t } from "../language";
import type { Chosen, Kind } from "../state";
import type { AccountPanel } from "./account";
import type { Part, Step, Ui } from "./ui";

/**
 * The packs to choose from, those chosen, and how a change is made: the same in a room's set-up and in a custom dive.
 * `play` is the kind of play the packs are chosen for, when it is known (a room's mode), so their prompts are counted for it.
 * `market` are the marketplace packs the player added, offered only in a room.
 */
export type PackChoice = { builtIn: PackSummary[]; own: PackSummary[]; market?: PackSummary[]; chosen: Chosen; signedIn: boolean; play?: Play; choose: (changes: Partial<Chosen>) => void };

/** A pack's line says how many prompts it has for the play chosen for, or for each kind when that is not known yet. */
function counted(packs: PackSummary[], play: Play | undefined, on: boolean): string {
  const plays = { normal: 0, swarm: 0 };
  for (const pack of packs) for (const one of Object.keys(plays) as Play[]) plays[one] += pack.plays[one];
  return `${t().rooms.prompts(plays, play)} · ${on ? t().rooms.on : t().rooms.off}`;
}

export function packRows({ builtIn, own, market = [], chosen, signedIn, play, choose }: PackChoice, openBuiltIn: () => void): Part[] {
  const words = t().rooms;
  const built = chosen.builtIn.length;
  const all = builtIn.length;
  // Left and Right turn them all on, or all off.
  const flip = () => choose({ builtIn: built === all ? [] : builtIn.map((pack) => pack.id) });
  return [
    {
      kind: "press",
      id: "builtin",
      label: words.builtIn,
      value: built === all ? words.all : built ? t().count(built, all) : words.none,
      on: built > 0,
      press: openBuiltIn,
      shift: flip,
    },
    ...own.map((pack): Part => {
      const on = chosen.own.includes(pack.id);
      return {
        kind: "press",
        id: `pack:${pack.id}`,
        label: pack.name,
        value: counted([pack], play, on),
        on,
        press: () => choose({ own: on ? chosen.own.filter((id) => id !== pack.id) : [...chosen.own, pack.id] }),
      };
    }),
    ...market.map((pack): Part => {
      const ids = chosen.market ?? [];
      const on = ids.includes(pack.id);
      return {
        kind: "press",
        id: `market:${pack.id}`,
        label: t().market.community(pack.name),
        value: counted([pack], play, on),
        on,
        press: () => choose({ market: on ? ids.filter((id) => id !== pack.id) : [...ids, pack.id] }),
      };
    }),
    ...(signedIn ? [] : [{ kind: "note", text: words.signInForOwn } as Part]),
  ];
}

export function builtInRows({ builtIn, chosen, play, choose }: PackChoice): Part[] {
  const words = t().rooms;
  const all = chosen.builtIn.length === builtIn.length;
  return [
    { kind: "press", id: "builtin:all", label: words.allLine, value: counted(builtIn, play, all), on: all, press: () => choose({ builtIn: all ? [] : builtIn.map((pack) => pack.id) }) },
    ...builtIn.map((pack): Part => {
      const on = chosen.builtIn.includes(pack.id);
      return {
        kind: "press",
        id: `builtin:${pack.id}`,
        label: pack.name,
        value: counted([pack], play, on),
        on,
        press: () => choose({ builtIn: on ? chosen.builtIn.filter((id) => id !== pack.id) : [...chosen.builtIn, pack.id] }),
      };
    }),
  ];
}

/** A single player's dive from the packs they choose. The choice lasts until the page is closed. */
export class CustomPanel {
  private builtIn: PackSummary[] = [];
  private own: PackSummary[] = [];
  /** Null until the player chooses: every built-in pack of their language. */
  private builtInIds: string[] | null = null;
  private ownIds: string[] = [];
  private refused = false;
  /** A swarm was asked of packs with no prompt asked in one. */
  private short = false;

  constructor(
    private ui: Ui,
    private account: AccountPanel,
    private dive: (packs: Chosen, kind: Kind) => Promise<boolean>,
  ) {}

  show() {
    this.refused = false;
    this.short = false;
    // Asked each time: the language, and with it the built-in packs, may have changed, and packs may have been added.
    void fetch("/api/builtin").then(async (res) => res.ok && (this.builtIn = (await res.json()) as PackSummary[]));
    if (this.account.account) void fetch("/api/packs").then(async (res) => res.ok && (this.own = (await res.json()) as PackSummary[]));
    else this.own = [];
    this.ui.go(this.step);
  }

  /** Only packs still on offer count: another language's, or a pack since removed, are not. */
  private choice(): PackChoice {
    const offered = (packs: PackSummary[], ids: string[]) => ids.filter((id) => packs.some((pack) => pack.id === id));
    return {
      builtIn: this.builtIn,
      own: this.own,
      chosen: { builtIn: offered(this.builtIn, this.builtInIds ?? this.builtIn.map((pack) => pack.id)), own: offered(this.own, this.ownIds) },
      signedIn: !!this.account.account,
      choose: ({ builtIn, own }) => {
        this.refused = false;
        this.short = false;
        if (builtIn) this.builtInIds = builtIn;
        if (own) this.ownIds = own;
      },
    };
  }

  private start(kind: Kind) {
    const { chosen } = this.choice();
    if (!chosen.builtIn.length && !chosen.own.length) return void (this.refused = true);
    void this.dive(chosen, kind).then((started) => (this.short = !started && kind === "swarm"));
  }

  private step = (): Step => {
    const words = t().single;
    return {
      title: words.custom,
      rows: packRows(this.choice(), () => this.ui.go(this.builtInStep)),
      foot: [
        { kind: "gap" },
        [
          { kind: "press", id: "custom:descend", label: words.descend, press: () => this.start("descend") },
          { kind: "press", id: "custom:swarm", label: words.swarm, press: () => this.start("swarm") },
          { kind: "press", id: "custom:chaos", label: words.chaos, press: () => this.start("chaos") },
        ],
        ...(this.refused ? [{ kind: "note", text: words.noPacks, bad: true } as Part] : []),
        ...(this.short ? [{ kind: "note", text: words.noSwarm, bad: true } as Part] : []),
      ],
    };
  };

  private builtInStep = (): Step => ({ title: t().rooms.builtIn, rows: builtInRows(this.choice()) });
}

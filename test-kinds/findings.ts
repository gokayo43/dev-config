/** What the check refuses, as every rule of it answers. */
export interface Finding {
  readonly rule: "name" | "reach" | "page" | "old" | "walks" | "slower" | "settings" | "time";
  readonly file: string;
  readonly line?: number;
  /** What the file has a chain to, for a rule on what it loads. */
  readonly to?: string;
  readonly why: string;
  /** What to do about it. */
  readonly fix: string;
}

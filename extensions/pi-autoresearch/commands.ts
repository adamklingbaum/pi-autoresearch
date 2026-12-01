import type { AutocompleteItem } from "@earendil-works/pi-tui";

// The one list of /autoresearch subcommands. Completions, the usage line and
// the help text are all derived from it, so a new subcommand cannot be left
// out of one of them.
export interface Subcommand {
  name: string;
  description: string;
}

export const SUBCOMMANDS: readonly Subcommand[] = [
  { name: "off", description: "Pause when a playbook exists (legacy alias); use finalize to stop." },
  { name: "pause", description: "Pause the loop, keeping its state and a visible paused indicator." },
  { name: "resume", description: "Resume the paused experiment loop." },
  { name: "finalize", description: "Stop the loop and turn kept experiments into reviewable branches." },
  { name: "clear", description: "Delete the session log; remain paused if a playbook exists." },
  { name: "export", description: "Open a local live dashboard for the session log in your browser." },
  { name: "dashboard", description: "Open the fullscreen dashboard overlay in the terminal." },
  { name: "help", description: "Show this help." },
];

const FREE_TEXT: Subcommand = {
  name: "<text>",
  description: "Enter autoresearch mode and start or resume the loop.",
};

// Accepted but not offered as completions: `help` already covers them.
const HELP_ALIASES: ReadonlySet<string> = new Set(["help", "--help", "-h"]);

const EXAMPLES = [
  "/autoresearch optimize unit test runtime, monitor correctness",
  "/autoresearch model training, run 5 minutes of train.py and note the loss ratio as optimization target",
  "/autoresearch pause",
  "/autoresearch resume",
  "/autoresearch export",
  "/autoresearch dashboard",
];

const NAME_GUTTER = 2;
const BUDGET_FLAG = "--budget-usd";
const BUDGET_USAGE = "Use /autoresearch --budget-usd <amount> <goal> or /autoresearch resume --budget-usd <amount>.";
const COMMAND_WHITESPACE = /\s+/;
const DECIMAL_AMOUNT = /^(?:\d+|\d*\.\d+)$/;

function takeWord(text: string): [word: string, rest: string] {
  const end = text.search(COMMAND_WHITESPACE);
  return end < 0 ? [text, ""] : [text.slice(0, end), text.slice(end).trimStart()];
}

export function parseAutoresearchArgs(input: string): { args: string; budget?: { amount: string; usd: number } } | { error: string } {
  const text = input.trim();
  const [first, rest] = takeWord(text);
  const resume = first.toLowerCase() === "resume";
  const [flag, valueAndGoal] = resume ? takeWord(rest) : [first, rest];
  const hasFlag = (args: string) => args.toLowerCase().split(COMMAND_WHITESPACE).some((word) =>
    word === BUDGET_FLAG || word.startsWith(`${BUDGET_FLAG}=`),
  );
  if (flag.toLowerCase() !== BUDGET_FLAG) return hasFlag(text) ? { error: BUDGET_USAGE } : { args: text };

  const [amount, goal] = takeWord(valueAndGoal);
  const usd = Number(amount);
  if (!DECIMAL_AMOUNT.test(amount) || !Number.isFinite(usd) || usd <= 0) {
    return { error: "--budget-usd requires a positive dollar amount." };
  }

  const command = goal.toLowerCase();
  const unsupportedGoal = resume ? goal !== "" : isHelpRequest(command) || command === "on" || isSubcommandName(command);
  if (hasFlag(goal) || unsupportedGoal) {
    return { error: BUDGET_USAGE };
  }
  return { args: resume ? "resume" : goal, budget: { amount, usd } };
}

export function isHelpRequest(command: string): boolean {
  return command.length === 0 || HELP_ALIASES.has(command);
}

export function getAutoresearchArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  const typed = argumentPrefix.trim().toLowerCase();
  // pi applies an open completion on Enter instead of submitting, so offering
  // a subcommand that is already typed in full would make it take two Enters.
  if (isSubcommandName(typed)) return null;
  const matches = SUBCOMMANDS.filter((subcommand) => subcommand.name.startsWith(typed));
  return matches.length > 0 ? matches.map(toAutocompleteItem) : null;
}

export function renderAutoresearchHelp(): string {
  return [
    usageLine(),
    "",
    ...describedLines([FREE_TEXT, ...SUBCOMMANDS]),
    "",
    "Set a budget for model calls:",
    "  /autoresearch --budget-usd <amount> <goal>",
    "  /autoresearch resume --budget-usd <amount>",
    "The flag overrides maxModelCostUsd in .auto/config.json. When you resume, earlier spending still counts.",
    "Autoresearch pauses after a turn if you've reached the budget. A turn can put you over budget.",
    "",
    "Examples:",
    ...EXAMPLES.map((example) => `  ${example}`),
  ].join("\n");
}

function isSubcommandName(typed: string): boolean {
  return SUBCOMMANDS.some((subcommand) => subcommand.name === typed);
}

function toAutocompleteItem(subcommand: Subcommand): AutocompleteItem {
  return { value: subcommand.name, label: subcommand.name, description: subcommand.description };
}

function usageLine(): string {
  const names = [...SUBCOMMANDS, FREE_TEXT].map((entry) => entry.name);
  return `Usage: /autoresearch [${names.join("|")}]`;
}

function describedLines(entries: readonly Subcommand[]): string[] {
  const nameColumnWidth = Math.max(...entries.map((entry) => entry.name.length)) + NAME_GUTTER;
  return entries.map((entry) => `${entry.name.padEnd(nameColumnWidth)}${entry.description}`);
}

#!/usr/bin/env node

import { formatSkillReviewReport, listSkillReviewPrompts, runSkillReview } from "./skill-review";
import { isDirectExecution } from "./is-direct-execution";

type CliIo = Pick<Console, "error" | "log">;

interface ParsedArgs {
  cwd: string;
  help: boolean;
  json: boolean;
  command: string;
  positionals: string[];
  reviewPrompt: string;
  errors: string[];
}

function reviewHelpText(): string {
  return [
    "askr skills review - Evaluate generated output against deterministic prompt rubrics",
    "",
    "Usage:",
    "  askr skills review list",
    "  askr skills review <prompt-id> [--cwd <dir>] [--json]",
    "",
    "Options:",
    "  --cwd <dir>   File or directory to review (default: current directory)",
    "  --json        Print machine-readable JSON output",
    "  --help        Show this help message",
    "",
    "Examples:",
    "  askr skills review foundation --cwd ./candidate-app",
    "  askr skills review reject-react-query --cwd ./scratch-output",
  ].join("\n");
}

function parseArgs(args: string[]): ParsedArgs {
  const positional: string[] = [];
  const parsed = {
    cwd: process.cwd(),
    help: false,
    json: false,
    errors: [] as string[],
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--cwd") {
      const value = args[i + 1];
      if (!value || value.startsWith("-")) parsed.errors.push("Missing value for --cwd");
      else {
        parsed.cwd = value;
        i += 1;
      }
    } else if (arg.startsWith("-")) {
      parsed.errors.push(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return {
    ...parsed,
    command: positional[0] || "",
    positionals: positional,
    reviewPrompt: positional[1] || "",
  };
}

async function reviewSkills(parsed: ParsedArgs, io: CliIo): Promise<number> {
  if (parsed.help || !parsed.reviewPrompt) {
    io.log(reviewHelpText());
    return 0;
  }

  if (parsed.reviewPrompt === "list") {
    const prompts = listSkillReviewPrompts();
    for (const prompt of prompts) {
      io.log(`${prompt.id}\t${prompt.title}`);
    }
    return 0;
  }

  try {
    const result = await runSkillReview(parsed.reviewPrompt, { cwd: parsed.cwd });
    io.log(parsed.json ? JSON.stringify(result, null, 2) : formatSkillReviewReport(result));
    return result.status === "pass" ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.error(message);
    const errorCode =
      typeof error === "object" && error && "code" in error
        ? String((error as { code?: string }).code)
        : "";
    if (errorCode === "UNKNOWN_REVIEW_PROMPT") {
      io.error("Run `askr skills review list` to see available prompt ids.");
    }
    return 1;
  }
}

export async function runSkillsCli(
  args: string[] = process.argv.slice(2),
  io: CliIo = console,
): Promise<number> {
  const parsed = parseArgs(args);

  if (parsed.errors.length > 0) {
    for (const error of parsed.errors) io.error(error);
    return 1;
  }

  if (!parsed.command) {
    io.log(reviewHelpText());
    return 0;
  }
  if (parsed.command !== "review") {
    io.error("Manage Askr skills with GitHub CLI: gh skill install askrjs/askr");
    return 1;
  }
  if (parsed.positionals.length > 2) {
    io.error(reviewHelpText());
    return 1;
  }
  return reviewSkills(parsed, io);
}

async function main(): Promise<void> {
  const code = await runSkillsCli(process.argv.slice(2));
  process.exit(code);
}

if (isDirectExecution(import.meta.url)) {
  void main();
}
